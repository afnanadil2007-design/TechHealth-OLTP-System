import assert from 'node:assert/strict';
import { get } from 'node:http';
import { after, before, test } from 'node:test';
import { connect, target } from '../app/database.js';
import { request, serve, tablePath } from './studio-fixture.js';

let app, op, viewer, admin;
const call = (path, options) => request(app.origin,path,options);
const read = (table,params) => call(tablePath(table,params),{cookie:op});
const mutate = (table,action,data,cookie=op) => call(tablePath(table,{action}),{cookie,data});

before(async () => {
  assert.match(target(),/^TechHealth_Test_/);
  admin = await connect('admin');
  app = await serve();
  op = (await call('login',{data:{username:'operator',password:app.operator}})).cookie;
  viewer = (await call('login',{data:{username:'viewer',password:app.viewer}})).cookie;
  assert.ok(op && viewer);
});
after(async () => {
  if (app) await app.close();
  if (admin) await admin.close();
});

test('session, host, request bounds and viewer authorization',async () => {
  assert.equal((await call('overview')).status,401);
  const deniedHost = await new Promise((resolve,reject) => {
    get(`${app.origin}/api/session`,{headers:{Host:'localhost'}},res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error',reject);
  });
  assert.equal(deniedHost,403);
  assert.equal((await call('overview',{cookie:viewer})).body.counts.database_name,target());
  assert.equal((await call('login',{data:{username:'operator',password:'incorrect'}})).status,401);
  assert.equal((await call('etl',{cookie:viewer,data:{}})).status,403);
  assert.equal((await mutate('oltp.GeoLocation','create',{values:{}},viewer)).status,403);
  assert.equal((await call('etl',{cookie:op,data:{},headers:{Origin:'http://127.0.0.1:1'}})).status,403);
  assert.equal((await call('query',{cookie:op,data:{text:'x'.repeat(8200)}})).status,413);
  assert.equal((await call('logout',{cookie:viewer,data:{}})).status,200);
  assert.equal((await call('overview',{cookie:viewer})).status,401);
});

test('metadata uses composite foreign key ordinal and bounded SELECT',async () => {
  const data = await call('schema',{cookie:op});
  assert.ok(data.body.tables.some(table => table.name === 'dw.FactSales' && table.kind === 'Fact'));
  assert.deepEqual(data.body.relationships.find(edge => edge.name==='FK_Tickets_DeviceOwner').pairs,
    [{child:'device_id',parent:'device_id'},{child:'user_id',parent:'user_id'}]);
  const result = await call('query',{cookie:op,data:{text:'SELECT sale_id,total_amount FROM dw.FactSales ORDER BY sale_id'}});
  assert.equal(result.status,200);
  assert.equal(result.body.rows.length,6);
  assert.deepEqual(result.body.columns,['sale_id','total_amount']);
  assert.equal((await call('query',{cookie:op,data:{text:'DELETE FROM oltp.Sales'}})).status,400);
  assert.equal((await call('query',{cookie:op,data:{text:'SELECT * FROM sys.tables'}})).status,400);
  assert.equal((await read('sys.tables')).status,404);
  assert.equal((await read('oltp.Sales',{sort:'--'})).status,400);
});

test('every editable entity persists changes; sales are append-only',async () => {
  const records = [
    ['oltp.GeoLocation',{city:"Fixture's Bay",state:null,country:'Exampleland'},'location_id',null,{country:'Testland'}],
    ['oltp.Customers',{user_id:'UAPI',gender:'F',age:'32',subscription_type:'Basic'},'user_id','UAPI',{age:'33'}],
    ['oltp.Products',{product_id:'P-API',product_name:'Fixture band',product_category:'Accessory'},'product_key',null,{product_name:'Fixture strap'}],
    ['oltp.Coaches',{coach_id:'CAPI',first_name:'Fixture'},'coach_id','CAPI',{specialization:'Activity'}],
    ['oltp.Coach_Customer',{coach_id:'CAPI',user_id:'UAPI',start_date:'2025-03-01'},'id',null,{end_date:'2025-03-31'}],
    ['oltp.Devices',{device_id:'DAPI',user_id:'UAPI',device_type:'Band',purchase_date:'2025-03-01',last_sync_date:'2025-03-01',
      firmware_version:'1.0',battery_life_days:'1',sync_frequency_daily:'0',active_hours_daily:'0',total_steps_recorded:'0',
      total_workouts_recorded:'0',device_status:'Active'},'device_id','DAPI',{device_status:'Inactive'}],
    ['oltp.HealthMetrics',{record_id:'HAPI',user_id:'UAPI',month_date:'2025-03-01',avg_heart_rate:'75',avg_resting_heart_rate:'61',
      avg_daily_steps:'4000',avg_sleep_hours:'7',avg_deep_sleep_hours:'2',avg_daily_calories:'2100',avg_exercise_minutes:'30',
      avg_blood_oxygen:'98',total_active_days:'15',workout_frequency:'3'},'record_id','HAPI',{avg_daily_steps:'4100'}],
    ['oltp.Service_Tickets',{ticket_id:'TAPI',user_id:'UAPI',device_id:'DAPI',creation_date:'2025-03-01'},
      'ticket_id','TAPI',{ticket_status:'Resolved',resolution_date:'2025-03-03'}],
  ];
  const deletions = [];
  try {
    for (const [table,values,keyField,provided,changes] of records) {
      const created = await mutate(table,'create',{values});
      assert.equal(created.status,200,`create ${table}: ${created.body.error ?? ''}`);
      const page = await read(table,provided ? {prefix:provided} : {sort:keyField,direction:'desc'});
      const row = page.body.rows[0];
      assert.ok(row);
      const key = {[keyField]:row[keyField]};
      deletions.unshift([table,key]);
      const updated = await mutate(table,'update',{key,values:changes});
      assert.equal(updated.status,200,`update ${table}: ${updated.body.error ?? ''}`);
      const refreshed = (await read(table,{prefix:String(row[keyField])})).body.rows.find(r => r[keyField] === row[keyField]);
      for (const [col,value] of Object.entries(changes)) assert.equal(String(refreshed[col]).slice(0,value.length),value);
    }
    assert.equal((await mutate('oltp.Customers','delete',{key:{user_id:'UAPI'}})).status,409);
    assert.equal((await mutate('oltp.Customers','update',{key:{user_id:'UAPI'},values:{location_id:'-1'}})).status,409);
    assert.equal((await mutate('oltp.Sales','create',{values:{
      sale_id:'SAPI',user_id:'UAPI',sale_date:'2025-03-01',product_id:'P-API',unit_price:'10.00',quantity:'2',
      payment_method:'PayPal',sales_channel:'Online',region:'North',sales_rep_id:'R001',
    }})).status,200);
    assert.equal((await mutate('oltp.Sales','delete',{key:{sale_id:'SAPI'}})).status,403);
    assert.equal((await mutate('oltp.Sales','update',{key:{sale_id:'SAPI'},values:{quantity:'3'}})).status,403);
    assert.equal((await mutate('dw.FactSales','delete',{key:{sale_id:'S001'}})).status,403);
  } finally {
    await admin.request().query("DELETE FROM oltp.Sales WHERE sale_id='SAPI'");
    for (const [table,key] of deletions) {
      assert.equal((await mutate(table,'delete',{key})).status,200,`delete ${table}`);
      const [field,value] = Object.entries(key)[0];
      assert.ok(!(await read(table,{prefix:String(value)})).body.rows.some(row => row[field] === value));
    }
  }
});

test('pagination and execution row cap hold against SQL Server',async () => {
  await admin.request().query(`WITH n AS (SELECT 1 AS i UNION ALL SELECT i+1 FROM n WHERE i<103)
    INSERT oltp.GeoLocation(city,country) SELECT CONCAT('Paging ',i),'Fixture' FROM n OPTION(MAXRECURSION 103);`);
  try {
    const first = (await read('oltp.GeoLocation',{sort:'city',direction:'desc'})).body;
    const second = (await read('oltp.GeoLocation',{sort:'city',direction:'desc',offset:'25'})).body;
    assert.equal(first.rows.length,25);
    assert.equal(first.more,true);
    assert.ok(!first.rows.some(a => second.rows.some(b => a.location_id===b.location_id)));
    const result = (await call('query',{cookie:op,data:{text:'SELECT city FROM oltp.GeoLocation'}})).body;
    assert.equal(result.rows.length,100);
    assert.equal(result.truncated,true);
  } finally {
    await admin.request().query("DELETE FROM oltp.GeoLocation WHERE country='Fixture'");
  }
});

test('restart keeps SQL data and invalidates in-memory sessions',async () => {
  await app.close();
  app = await serve();
  assert.equal((await call('overview',{cookie:op})).status,401);
  const signed = await call('login',{data:{username:'operator',password:app.operator}});
  op = signed.cookie;
  assert.equal((await call('overview',{cookie:op})).body.last.sales_total,284.74);
});


test('unavailable database produces a bounded response after successful authentication',async () => {
  const previous = process.env.TH_SQL_PORT;
  process.env.TH_SQL_PORT = '1';
  const isolated = await serve();
  try {
    const session = await request(isolated.origin,'login',{data:{username:'operator',password:isolated.operator}});
    assert.equal(session.status,200);
    const result = await request(isolated.origin,'overview',{cookie:session.cookie});
    assert.equal(result.status,503);
    assert.equal(result.body.error,'The database operation could not complete. Check the local connection and load history.');
  } finally {
    if (previous === undefined) delete process.env.TH_SQL_PORT;
    else process.env.TH_SQL_PORT = previous;
    await isolated.close();
  }
});
