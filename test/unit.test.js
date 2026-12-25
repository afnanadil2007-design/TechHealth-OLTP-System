import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batches } from '../scripts/batches.js';
import { compileQuery, examples } from '../app/query.js';
import { bind } from '../app/catalog.js';
import { localAuth, passwordHash } from '../app/auth.js';
import { databaseRole, roleLogin } from '../app/database.js';

test('batch splitter ignores quoted and commented GO, rejects directives', () => {
  const source = "SELECT 'alpha\nGO\nbeta';\n/* block\n/* nested */\nGO\n*/\nGO -- split\nSELECT [a]]b];";
  const result = batches(source);
  assert.equal(result.length,2);
  assert.match(result[0],/alpha\nGO\nbeta/);
  assert.equal(result[1],'SELECT [a]]b];');
  assert.throws(() => batches('SELECT 1\nGO 2'));
  assert.throws(() => batches(':r another.sql'));
  assert.throws(() => batches("SELECT 'missing"));
});

test('runtime logins never share a case-insensitive name with a database role', () => {
  const original = process.env.TH_DB;
  try {
    for (const name of [undefined,'TechHealth','TechHealth_Demo_2','TechHealth_Test_CI']) {
      if (name === undefined) delete process.env.TH_DB;
      else process.env.TH_DB = name;
      const logins = ['read','write'].map(role => roleLogin(role).toLowerCase());
      for (const role of Object.values(databaseRole)) assert.ok(!logins.includes(role.toLowerCase()),`${name}: ${role}`);
    }
  } finally {
    if (original === undefined) delete process.env.TH_DB;
    else process.env.TH_DB = original;
  }
});

const metadata = {tables:[{
  name:'oltp.Sales', key:['sale_id'], columns:[{name:'sale_id'},{name:'quantity'}],
}]};

test('SELECT workspace compiles only known columns and single allowlisted sources', () => {
  assert.equal(compileQuery('select Sale_id, quantity from OLTP.sales order by quantity DESC',metadata),
    'SELECT TOP (101) [sale_id], [quantity] FROM [oltp].[Sales] ORDER BY [quantity] DESC, [sale_id]');
  assert.equal(compileQuery(examples.running.text,metadata),examples.running.text);
  for (const unsupported of [
    'SELECT missing FROM oltp.Sales', 'SELECT * FROM other.Sales', 'SELECT * FROM master.dbo.Sales',
    'SELECT * INTO oltp.Sample FROM oltp.Sales', 'UPDATE oltp.Sales SET quantity=0',
    'SELECT * FROM oltp.Sales; SELECT * FROM oltp.Sales', 'SELECT * FROM oltp.Sales\nGO',
    'SELECT quantity,QUANTITY FROM oltp.Sales', 'SELECT GETDATE() FROM oltp.Sales',
  ]) assert.throws(() => compileQuery(unsupported,metadata), {status:400});
});

test('SQL binding checks dates, full bigint range and string lengths', () => {
  const request = { input(name,type,value) { this.value = value; } };
  bind(request,'v',{name:'steps',type:'bigint'},'9223372036854775807');
  assert.equal(request.value,9223372036854775807n);
  assert.throws(() => bind(request,'v',{name:'steps',type:'bigint'},'9223372036854775808'),{status:400});
  assert.throws(() => bind(request,'v',{name:'date',type:'date'},'2025-02-29'),{status:400});
  assert.throws(() => bind(request,'v',{name:'name',type:'varchar',max_length:2},'aaa'),{status:400});
});

test('sign-in throttling, session expiry and logout', async () => {
  const password = 'test-only password fixture';
  const hash = await passwordHash(password);
  let current = 100;
  const auth = localAuth(hash,undefined,() => current);
  const request = {headers:{}};
  for (let tries = 0; tries < 6; tries++) {
    await assert.rejects(auth.login(request,{username:'operator',password:'wrong'}),{status:401});
  }
  await assert.rejects(auth.login(request,{username:'operator',password}),{status:429});
  current += 60001;
  const logged = await auth.login(request,{username:'operator',password});
  assert.match(logged.header,/HttpOnly; SameSite=Strict; Path=\//);
  request.headers.cookie = logged.header.split(';')[0];
  assert.equal(auth.get(request).role,'operator');
  assert.match(auth.logout(request),/Max-Age=0/);
  assert.equal(auth.get(request).role,undefined);
  const fresh = await auth.login(request,{username:'operator',password});
  request.headers.cookie = fresh.header.split(';')[0];
  current += 8*60*60*1000;
  assert.equal(auth.get(request).role,undefined);
});
