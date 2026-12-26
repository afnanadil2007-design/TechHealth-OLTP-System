import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { assistant } from './ai/assistant.js';
import { localAuth } from './auth.js';
import { connect, errorCode, target } from './database.js';
import { catalog, getTable, page, Problem, rows } from './catalog.js';
import { dashboard, examples, runQuery } from './query.js';
import { compileSelect } from './select.js';
import { write } from './write.js';

const staticFiles = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/studio.css',['studio.css','text/css; charset=utf-8']],
  ['/studio.js',['studio.js','text/javascript; charset=utf-8']],
  ['/workspace.js',['workspace.js','text/javascript; charset=utf-8']],
]);

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') throw new Problem(415,'Use application/json.');
  if (Number(req.headers['content-length']) > 8192) throw new Problem(413,'Request exceeds 8 KB.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn:false })) {
    size += chunk.length;
    if (size > 8192) throw new Problem(413,'Request exceeds 8 KB.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new Problem(400,'Provide a JSON object.');
  }
}

function response(res,status,data) {
  if (!res.destroyed) res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8' }).end(JSON.stringify(data));
}

function failure(error) {
  if (error instanceof Problem) return [error.status,error.message];
  if ([2601,2627].includes(error.number)) return [409,'A row already uses this key or unique value.'];
  if (error.number === 547) return [409,'A required relationship or a check constraint rejected the change.'];
  if (error.number === 51101) return [409,'A warehouse refresh is already in progress.'];
  if (error.code === 'ETIMEOUT') return [504,'The database request exceeded its time limit.'];
  if (error.code === 'ECANCEL') return [499,'Request cancelled.'];
  console.error(`TechHealth request failed ${errorCode(error) || 'INTERNAL'}`);
  return [503,'The database operation could not complete. Check the local connection and load history.'];
}

export function studio({ port = 18742, operatorHash, viewerHash, ai } = {}) {
  const auth = localAuth(operatorHash,viewerHash);
  const host = `127.0.0.1:${port}`;
  const origin = `http://${host}`;
  const pools = new Map();
  const ask = assistant(ai);
  let etlActive = false;
  let queries = 0;
  function pool(role) {
    if (!pools.has(role)) {
      pools.set(role,connect(role).catch(error => {
        pools.delete(role);
        throw error;
      }));
    }
    return pools.get(role);
  }

  // Every query path shares this gate: compile, bound concurrency, run as the SQL reader, cancel on disconnect.
  async function execute(res,read,compile) {
    if (queries >= 2) throw new Problem(429,'Two queries are running. Try again after they complete.');
    queries++;
    const request = read.request();
    const cancel = () => request.cancel();
    try {
      const compiled = await compile();
      if (res.destroyed) throw new Problem(499,'Request cancelled.');
      res.once('close',cancel);
      return await runQuery(request,compiled);
    } finally {
      res.removeListener('close',cancel);
      queries--;
    }
  }

  const server = createServer({ maxHeaderSize:8192, headersTimeout:8000, requestTimeout:12000,
    connectionsCheckingInterval:1000 }, async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    try {
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
          (req.method !== 'GET' && req.headers.origin !== origin)) throw new Problem(403,'Use the local Studio origin.');
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw new Problem(400,'Invalid request path.');
      const url = new URL(req.url,origin);
      const path = url.pathname;
      if (req.method === 'GET' && staticFiles.has(path)) {
        const [file,mime] = staticFiles.get(path);
        const content = await readFile(new URL(`public/${file}`,import.meta.url));
        res.writeHead(200,{ 'Content-Type':mime }).end(content);
        return;
      }
      const { role,state } = auth.get(req);
      if (req.method === 'GET' && path === '/api/session') return response(res,200,{role:role ?? null});
      if (req.method === 'POST' && path === '/api/login') {
        const session = await auth.login(req,await body(req));
        res.setHeader('Set-Cookie',session.header);
        return response(res,200,{role:session.role});
      }
      if (!role) throw new Problem(401,'Sign in to continue.');
      if (req.method === 'POST' && path === '/api/logout') {
        res.setHeader('Set-Cookie',auth.logout(req));
        return response(res,200,{signedOut:true});
      }
      if (req.method === 'POST' && path === '/api/etl') {
        if (role !== 'operator') throw new Problem(403,'Only the operator can refresh the warehouse.');
        if (etlActive) throw new Problem(409,'A warehouse refresh is already in progress.');
        etlActive = true;
        let dedicated;
        try {
          dedicated = await connect('write',target(),45000);
          const result = await dedicated.request().execute('etl.RefreshWarehouse');
          return response(res,200,{run:result.recordset[0]});
        } finally {
          if (dedicated) await dedicated.close();
          etlActive = false;
        }
      }
      const read = await pool('read');
      if (req.method === 'GET' && path === '/api/overview') {
        const data = await read.request().query(`
          SELECT DB_NAME() AS database_name, (SELECT COUNT(*) FROM oltp.Customers) AS customers,
            (SELECT COUNT(*) FROM oltp.Products) AS products, (SELECT COUNT(*) FROM oltp.Sales) AS sales,
            (SELECT COUNT(*) FROM sys.tables WHERE schema_id=SCHEMA_ID('dw')) AS warehouse_tables;
          SELECT TOP (1) * FROM etl.LoadRun WHERE status='Succeeded' ORDER BY run_id DESC;`);
        return response(res,200,{ counts:data.recordsets[0][0], last:data.recordsets[1][0] ?? null });
      }
      if (req.method === 'GET' && path === '/api/etl') return response(res,200,{
        active:etlActive, runs:await rows(read,'SELECT TOP (25) * FROM etl.LoadRun ORDER BY run_id DESC'),
      });
      if (req.method === 'GET' && path === '/api/analytics') {
        return response(res,200,await dashboard(read,url.searchParams.get('month')));
      }
      if (req.method === 'GET' && path === '/api/examples') return response(res,200,Object.values(examples));
      if (req.method === 'GET' && path === '/api/schema') return response(res,200,await catalog(read));
      if (req.method === 'GET' && path === '/api/table') {
        const table = getTable(await catalog(read),url.searchParams.get('name'));
        return response(res,200,await page(read,table,url.searchParams));
      }
      if (req.method === 'POST' && path === '/api/table') {
        if (role !== 'operator') throw new Problem(403,'Only the operator can edit operational rows.');
        const action = url.searchParams.get('action');
        if (!['create','update','delete'].includes(action)) throw new Problem(400,'Unknown table operation.');
        const table = getTable(await catalog(read),url.searchParams.get('name'));
        return response(res,200,await write(await pool('write'),table,action,await body(req)));
      }
      if (req.method === 'POST' && path === '/api/query') {
        const { text } = await body(req);
        return response(res,200,await execute(res,read,async () => compileSelect(text,await catalog(read))));
      }
      if (path.startsWith('/api/ai/')) {
        if (role !== 'operator') throw new Problem(403,'Only the operator can use Ask AI.');
        const abort = new AbortController();
        res.once('close',() => abort.abort());
        return response(res,200,await ask(req.method,path.slice(8),{ role,state,pool:read,signal:abort.signal,
          data:req.method === 'POST' ? await body(req) : {},execute:compile => execute(res,read,compile) }));
      }
      throw new Problem(404,'Unknown Studio route.');
    } catch (error) {
      const [status,message] = failure(error);
      if ([413,415].includes(status)) res.setHeader('Connection','close');
      response(res,status,{error:message});
    }
  });
  server.maxConnections = 32;
  server.on('close',() => {
    for (const pending of pools.values()) pending.then(connection => connection.close()).catch(() => {});
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.TH_UI_PORT ?? 18742);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid TH_UI_PORT.');
  const server = studio({ port,operatorHash:process.env.TH_OPERATOR_HASH,viewerHash:process.env.TH_VIEWER_HASH });
  server.listen(port,'127.0.0.1',() => console.log(`TechHealth Data Studio: http://127.0.0.1:${port}`));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => server.close());
}
