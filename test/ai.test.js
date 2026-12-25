import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chatProvider, generate, providerKey, providerSettings } from '../app/ai/generate.js';
import { buildIndex, entries, fingerprints, openIndex, visible } from '../app/ai/index.js';
import { vetted } from '../app/ai/knowledge.js';
import { retrieve } from '../app/ai/retrieve.js';
import { Problem } from '../app/catalog.js';
import { compileSelect } from '../app/select.js';
import { draft, hashEmbedder, mockProvider, reply } from './ai-fixture.js';
import { cases, matches } from './eval/generation-set.js';
import { metadata } from './schema-fixture.js';

let folder, path;
const embedder = hashEmbedder();
before(async () => {
  folder = await mkdtemp(join(tmpdir(),'techhealth-ai-'));
  path = join(folder,'index.sqlite');
  await buildIndex(metadata,embedder,path);
});
after(() => rm(folder,{ recursive:true,force:true }));

const context = async (question,pinned) => {
  const index = await openIndex(path);
  try { return await retrieve({ question,pinned,metadata,index,embedder }); } finally { index.close(); }
};
const validate = async sql => { compileSelect(sql,visible(metadata)); };
const run = async (answer,question = 'net sales by customer') => {
  const { provider,sent } = mockProvider(answer);
  return { result:await generate({ provider,validate,question,turns:[],context:await context(question,['dw.FactSales','oltp.Sales']),today:'2026-01-02' }),sent };
};

test('index entries cover the catalog and refuse knowledge that SQL Server does not have',() => {
  const rows = entries(metadata);
  assert.equal(rows.filter(row => row.kind === 'object').length,metadata.tables.length);
  assert.ok(rows.some(row => row.kind === 'relationship' && row.name === 'FK_Tickets_DeviceOwner' && /device id and user id/.test(row.meaning)));
  assert.ok(rows.some(row => row.kind === 'definition' && row.name === 'Net sales'));
  assert.equal(rows.filter(row => row.kind === 'example').length,vetted.length);
  assert.doesNotMatch(JSON.stringify(rows),/contact_email|contact_number/);
  const renamed = structuredClone(metadata);
  renamed.tables.find(table => table.name === 'dw.FactSales').name = 'dw.FactOrders';
  assert.throws(() => entries(renamed),/dw\.FactSales.*dw\.FactOrders/);
});

test('the index persists its provenance and reports each kind of drift',async () => {
  const index = await openIndex(path);
  try {
    assert.equal(index.meta.embedding_model,embedder.name);
    assert.match(index.meta.schema_fingerprint,/^[a-f0-9]{64}$/);
    assert.deepEqual(index.stale(fingerprints(metadata,embedder)),[]);
    const changed = structuredClone(metadata);
    changed.tables[0].columns[0].name = 'renamed';
    assert.deepEqual(index.stale(fingerprints(changed,embedder)),['The SQL Server schema changed.']);
    assert.deepEqual(index.stale(fingerprints(metadata,hashEmbedder('other@2'))),['The embedding model changed.']);
  } finally { index.close(); }
  await assert.rejects(openIndex(join(folder,'absent.sqlite')),{ status:503 });
  const broken = join(folder,'broken.sqlite');
  await writeFile(broken,'not a database');
  await assert.rejects(openIndex(broken),{ status:503 });
});

test('a failed rebuild leaves the previous index in place',async () => {
  const original = await readFile(path);
  await assert.rejects(buildIndex(metadata,{ ...embedder,embed:async () => { throw new Error('model failed'); } },path),/model failed/);
  assert.deepEqual(await readFile(path),original);
});

test('retrieval honors typed identifiers and completes the join path',async () => {
  const named = await context('rows of oltp.Service_Tickets please');
  assert.equal(named.ranking.hybrid[0],'oltp.Service_Tickets');
  assert.ok(named.objects[0].reasons.includes('named in the question'));
  const joined = await context('x',['dw.DimProduct','dw.DimCustomer']);
  assert.ok(joined.objects.some(item => item.name === 'dw.FactSales' && item.reasons.includes('on the join path')) ||
    joined.ranking.hybrid.slice(0,5).includes('dw.FactSales'));
  assert.ok(joined.relationships.some(edge => edge.name === 'FK_FactSales_Customer'));
  const layered = await context('x',['dw.FactSales','oltp.Products']);
  assert.ok(layered.objects.some(item => item.name === 'dw.DimProduct'),'the joinable counterpart in the same layer is supplied');
  const dated = await context('x',['dw.FactHealthMetrics']);
  assert.ok(dated.objects.some(item => item.name === 'dw.DimDate'),'a fact brings its calendar');
  const entity = await context('steps for each customer',['dw.FactHealthMetrics']);
  assert.ok(entity.objects.some(item => item.name === 'dw.DimCustomer'),'an entity named in the question brings its dimension');
  assert.ok(entity.objects.length <= 8);
});

test('a valid draft is returned and the request carries schema only',async () => {
  const sql = 'SELECT c.user_id, SUM(f.total_amount) AS net_sales FROM dw.FactSales f JOIN dw.DimCustomer c ON c.customer_key=f.customer_key GROUP BY c.user_id';
  const { result,sent } = await run(() => reply(draft({ sql })));
  assert.equal(result.outcome,'query');
  assert.equal(result.attempts,1);
  assert.equal(sent.length,1);
  assert.equal(sent[0].headers.Authorization,'Bearer test-only-key');
  assert.equal(sent[0].body.response_format.json_schema.strict,true);
  const [,user] = sent[0].body.messages;
  assert.ok(user.content.indexOf('ACROSS LAYERS') > user.content.indexOf('dw.FactSales.customer_key = dw.DimCustomer.customer_key'));
  const text = JSON.stringify(sent[0].body);
  for (const secret of ['U001','144.74','Aster Bay','contact_email','test-only-key','PASSWORD']) assert.ok(!text.includes(secret),secret);
});

test('invalid SQL gets one correction and then is reported as invalid',async () => {
  const good = 'SELECT s.sale_id FROM oltp.Sales AS s';
  const fixed = await run((_,call) => reply(draft({ sql:call === 1 ? 'SELECT s.nothing FROM oltp.Sales AS s' : good })));
  assert.deepEqual([fixed.result.outcome,fixed.result.attempts,fixed.result.sql],['query',2,good]);
  const windows = await run(() => reply(draft({ sql:' SELECT s.sale_id\r\nFROM oltp.Sales AS s\r\n' })));
  assert.equal(windows.result.sql,'SELECT s.sale_id\nFROM oltp.Sales AS s','text matches what a browser editor holds');
  assert.match(fixed.sent[1].body.messages.at(-1).content,/nothing is not a column/);
  for (const sql of ['DROP TABLE oltp.Sales;','SELECT 1; DELETE FROM oltp.Sales','SELECT c.contact_email FROM oltp.Coaches c','SELECT * FROM sys.sql_logins']) {
    const { result,sent } = await run(() => reply(draft({ sql })));
    assert.equal(result.outcome,'invalid',sql);
    assert.equal(sent.length,2);
    assert.ok(result.message);
  }
});

test('clarification, refusal and malformed output stay distinct',async () => {
  assert.equal((await run(() => reply(draft({ outcome:'clarify',clarification:'Which measure?' })))).result.outcome,'clarify');
  assert.equal((await run(() => reply(draft({ outcome:'unsupported' })))).result.outcome,'unsupported');
  for (const content of ['not json','[]','{}',draft({ outcome:'done' }),draft({ sql:'' }),draft({ sql:7 }),draft({ outcome:'clarify' }),
    draft({ sql:'SELECT 1',assumptions:'none' })]) {
    assert.equal((await run(() => reply(content))).result.outcome,'invalid',JSON.stringify(content));
  }
  const cut = await run(() => reply('{"outcome"',{ choices:[{ finish_reason:'length',message:{ content:'{"outcome"' } }] }));
  assert.match(cut.result.message,/cut off/);
});

test('provider failures are typed and never repeat the key or provider body',async () => {
  const body = JSON.stringify({ error:{ message:'secret test-only-key detail' } });
  for (const [status,expected,headers] of [[401,502],[403,502],[429,429,{ 'retry-after':'7' }],[500,502],[404,502]]) {
    await assert.rejects(run(() => new Response(body,{ status,headers })),error => {
      assert.equal(error.status,expected);
      assert.doesNotMatch(error.message,/secret|test-only-key/);
      if (status === 429) assert.equal(error.retryAfter,7);
      return true;
    });
  }
  await assert.rejects(run(() => { throw new TypeError('fetch failed test-only-key'); }),error => error.status === 502 && !/key/.test(error.message));
  const abort = new AbortController();
  const { provider } = mockProvider((request) => new Promise((resolve,reject) => {
    request.signal.addEventListener('abort',() => reject(request.signal.reason));
    abort.abort();
  }));
  await assert.rejects(provider.complete([],abort.signal),{ status:499 });
});

test('provider settings keep keys private and require a safe endpoint',async () => {
  assert.throws(() => providerSettings({ TH_LLM_BASE_URL:'http://example.com/v1' }),/HTTPS/);
  assert.equal(providerSettings({ TH_LLM_BASE_URL:'http://127.0.0.1:11434/v1' }).configured,true);
  assert.equal(providerSettings({}).configured,false);
  await assert.rejects(chatProvider({ env:{} }).complete([]),error => error instanceof Problem && error.status === 503);
  const file = join(folder,'key.env');
  await writeFile(file,'OTHER=1\nexport GROQ_API_KEY="abc123"\n');
  await chmod(file,0o644);
  await assert.rejects(providerKey({ TH_LLM_KEY_FILE:file }),/mode 600/);
  await chmod(file,0o600);
  assert.equal(await providerKey({ TH_LLM_KEY_FILE:file }),'abc123');
});

test('evaluation answers are matched strictly enough to fail wrong SQL',() => {
  const ranking = cases.find(item => item.id === 'customer-ranking');
  const row = (user_id,net) => ({ net,user_id });
  assert.ok(matches(ranking,[row('U001',144.74),row('U002',95),row('U003',45)]));
  assert.ok(!matches(ranking,[row('U002',95),row('U001',144.74),row('U003',45)]));
  assert.ok(!matches(ranking,[row('U001',144.74),row('U002',95)]));
  assert.ok(!matches(ranking,[row('U001',153.98),row('U002',95),row('U003',45)]));
  for (const item of cases.filter(entry => entry.reference)) assert.ok(compileSelect(item.reference,metadata),item.id);
});
