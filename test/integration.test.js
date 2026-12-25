import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { connect, databaseRole, sql, target } from '../app/database.js';

let admin, reader, writer;
const refresh = () => writer.request().execute('etl.RefreshWarehouse');
const via = async (pool, text) => (await pool.request().query(text)).recordset;
const errorNumber = number => error => error.number === number;

before(async () => {
  assert.match(target(), /^TechHealth_Test_/);
  admin = await connect('admin');
  reader = await connect('read');
  writer = await connect('write');
});
after(async () => {
  for (const pool of [writer, reader, admin]) if (pool) await pool.close();
});

test('catalog and independent fixture totals', async () => {
  const inventory = await via(reader, `SELECT SCHEMA_NAME(schema_id) AS schema_name, COUNT(*) AS n
    FROM sys.tables WHERE SCHEMA_NAME(schema_id) IN ('oltp','dw') GROUP BY schema_id ORDER BY schema_name`);
  assert.deepEqual(inventory, [{ schema_name: 'dw', n: 11 }, { schema_name: 'oltp', n: 10 }]);
  const [source] = await via(reader, `SELECT COUNT(*) AS sales, SUM(quantity) AS units,
    SUM(total_amount) AS amount FROM oltp.Sales`);
  assert.deepEqual(source, { sales: 6, units: 9, amount: 284.74 });
  const [run] = (await refresh()).recordset;
  assert.deepEqual(['sales_rows','metric_rows','device_rows','ticket_rows','assignment_rows','sales_total'].map(k => Number(run[k])),
    [6, 4, 3, 3, 3, 284.74]);
  const months = await via(reader, 'SELECT month_start,net_sales FROM dw.SalesMonth ORDER BY month_start');
  assert.deepEqual(months.map(m => [m.month_start.toISOString().slice(0,10),m.net_sales]),
    [['2025-01-01',231],['2025-02-01',45],['2025-03-01',8.74]]);
  assert.deepEqual(await via(reader, `SELECT product_category,SUM(net_sales) AS total
    FROM dw.CategoryMonth GROUP BY product_category ORDER BY product_category`),
    [{ product_category:'Accessory',total:44.74 },{ product_category:'Device',total:195 },
      { product_category:'Subscription',total:45 }]);
  assert.deepEqual(await via(reader, `SELECT avg_daily_steps,avg_sleep_hours FROM dw.ActivityMonth
    WHERE month_start='20250101'`), [{ avg_daily_steps:5000,avg_sleep_hours:6.75 }]);
  assert.deepEqual(await via(reader, `SELECT ticket_status,avg_resolution_days FROM dw.TicketMonth
    ORDER BY ticket_status`), [{ ticket_status:'In Progress',avg_resolution_days:null },
    { ticket_status:'Open',avg_resolution_days:null }, { ticket_status:'Resolved',avg_resolution_days:2 }]);
  assert.deepEqual(await via(reader, `SELECT f.sale_id,c.user_id,p.product_id,l.city
    FROM dw.FactSales f JOIN dw.DimCustomer c ON c.customer_key=f.customer_key
    JOIN dw.DimProduct p ON p.product_key=f.product_key
    LEFT JOIN dw.DimLocation l ON l.location_key=f.customer_location_key
    WHERE f.sale_id IN ('S002','S004') ORDER BY f.sale_id`), [
    { sale_id:'S002',user_id:'U001',product_id:'P-STRAP',city:'Aster Bay' },
    { sale_id:'S004',user_id:'U003',product_id:'P-PLAN',city:null },
  ]);
  const defects = await via(admin, `SELECT name FROM sys.foreign_keys
    WHERE (is_disabled=1 OR is_not_trusted=1) AND SCHEMA_NAME(schema_id) IN ('oltp','dw')`);
  assert.deepEqual(defects, []);
});

test('constraints, procedure error propagation and transactional audit', async () => {
  const reject = (query, number) => assert.rejects(via(admin, query), errorNumber(number));
  await reject("UPDATE oltp.Customers SET age=121 WHERE user_id='U001'", 547);
  await reject("UPDATE oltp.Customers SET subscription_type=NULL WHERE user_id='U001'", 515);
  await reject("UPDATE oltp.Customers SET location_id=-1 WHERE user_id='U001'", 547);
  await reject("UPDATE oltp.Service_Tickets SET device_id='D002' WHERE ticket_id='T001'", 547);
  await reject("UPDATE oltp.HealthMetrics SET month_date='20250201' WHERE record_id='H001'", 2627);
  await reject("INSERT oltp.GeoLocation (city,state,country) VALUES ('Juniper Port',NULL,'Exampleland')", 2627);
  await reject("UPDATE oltp.Coach_Customer SET end_date='20240101' WHERE user_id='U001'", 547);
  await reject("DELETE oltp.Customers WHERE user_id='U001'", 547);
  await reject("EXEC oltp.ResolveServiceTickets @updateDate='20240101', @updateTicketStatus='Open'", 547);
  await reject("EXEC oltp.ResolveServiceTickets @updateDate=NULL, @updateTicketStatus='Open'", 51001);
  assert.deepEqual(await via(reader, `SELECT wellness_score FROM oltp.UserHealthSummary
    WHERE user_id='U001' AND month_date='20250201'`), [{wellness_score:1}]);
  assert.equal((await via(reader,'SELECT SUM(TotalSales) AS total FROM oltp.MultinationalSalesSummary'))[0].total,284.74);

  const transaction = new sql.Transaction(admin);
  await transaction.begin();
  try {
    const changed = await transaction.request().query(`
      UPDATE oltp.HealthMetrics SET avg_daily_steps=avg_daily_steps+1 WHERE user_id='U001';
      SELECT record_id,old_value,new_value FROM oltp.HealthMetricsAudit WHERE record_id IN ('H001','H002') ORDER BY record_id;`);
    assert.deepEqual(changed.recordset, [
      {record_id:'H001',old_value:6000,new_value:6001}, {record_id:'H002',old_value:10000,new_value:10001},
    ]);
    const resolved = await transaction.request().query(`
      EXEC oltp.ResolveServiceTickets @updateDate='20250210', @updateTicketStatus='Open'`);
    assert.deepEqual(resolved.recordset, [{resolved_count:1}]);
  } finally {
    await transaction.rollback();
  }
  assert.deepEqual(await via(reader, `SELECT record_id FROM oltp.HealthMetricsAudit WHERE record_id IN ('H001','H002')`), []);
  await via(admin, "UPDATE oltp.HealthMetrics SET avg_daily_steps=avg_daily_steps+2 WHERE record_id='H004'");
  assert.deepEqual(await via(reader, `SELECT record_id,old_value,new_value FROM oltp.HealthMetricsAudit WHERE record_id='H004'`),
    [{record_id:'H004',old_value:5000,new_value:5002}]);
  assert.deepEqual(await via(reader, "SELECT ticket_status FROM oltp.Service_Tickets WHERE ticket_id='T002'"),
    [{ticket_status:'Open'}]);
});

test('refresh staleness, repeatability, source update/delete and rollback/retry', async () => {
  const total = async () => (await via(reader,'SELECT COUNT(*) AS n,SUM(total_amount) AS total FROM dw.FactSales'))[0];
  await via(writer, `INSERT oltp.Sales (sale_id,user_id,sale_date,product_id,unit_price,quantity,payment_method,
    sales_channel,region,sales_rep_id) VALUES ('TEST-SALE','U001','20250401','P-STRAP',20,2,'PayPal','Online','North','R001')`);
  assert.deepEqual(await total(),{n:6,total:284.74});
  await refresh();
  await refresh();
  assert.deepEqual(await total(),{n:7,total:324.74});
  await via(admin, "UPDATE oltp.Products SET product_category='Practice' WHERE product_id='P-STRAP'");
  await via(admin, "DELETE oltp.Sales WHERE sale_id='TEST-SALE'");
  await admin.request().batch(`CREATE TRIGGER dw.TestAbortRefresh ON dw.FactServiceTickets AFTER INSERT
    AS THROW 51900, 'Disposable fixture: force rollback after sales load.', 1;`);
  try {
    await assert.rejects(refresh(),errorNumber(51900));
    assert.deepEqual(await total(),{n:7,total:324.74});
    assert.deepEqual(await via(reader,`SELECT TOP (1) status,error_number FROM etl.LoadRun ORDER BY run_id DESC`),
      [{status:'Failed',error_number:51900}]);
  } finally {
    await admin.request().batch('DROP TRIGGER dw.TestAbortRefresh');
  }
  await refresh();
  assert.deepEqual(await total(),{n:6,total:284.74});
  assert.deepEqual(await via(reader,`SELECT product_category FROM dw.DimProduct WHERE product_id='P-STRAP'`),
    [{product_category:'Practice'}]);
  await via(admin,"UPDATE oltp.Products SET product_category='Accessory' WHERE product_id='P-STRAP'");
  await refresh();
});

test('ETL lock serializes callers', async () => {
  const lock = new sql.Transaction(admin);
  await lock.begin();
  try {
    await lock.request().query(`DECLARE @result int;
      EXEC @result=sys.sp_getapplock @Resource=N'TechHealth.WarehouseRefresh',@LockMode='Exclusive',
        @LockOwner='Transaction',@LockTimeout=0,@DbPrincipal='techhealth_writer';
      IF @result < 0 THROW 51901, 'Could not acquire test lock.', 1;`);
    await assert.rejects(refresh(),errorNumber(51101));
  } finally {
    await lock.rollback();
  }
  await refresh();
});

test('direct database identities have distinct grants', async () => {
  await assert.rejects(via(reader,"UPDATE oltp.Products SET product_category='Test' WHERE 1=0"),errorNumber(229));
  await assert.rejects(via(reader,"SELECT sale_id INTO dw.PermissionProbe FROM dw.FactSales WHERE 1=0"),
    error => [229,262,2760].includes(error.number));
  await assert.rejects(via(reader,"CREATE TABLE oltp.PermissionProbe (id int)"),errorNumber(262));
  await assert.rejects(reader.request().execute('etl.RefreshWarehouse'),errorNumber(229));
  await assert.rejects(via(writer,"DELETE FROM dw.FactSales WHERE 1=0"),errorNumber(229));
  await assert.rejects(via(writer,"DELETE FROM oltp.HealthMetricsAudit WHERE 1=0"),errorNumber(229));
  await assert.rejects(via(writer,"DELETE FROM oltp.Sales WHERE 1=0"),errorNumber(229));
  assert.deepEqual(await via(reader,`SELECT HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','EXECUTE') AS broad_execute,
    (SELECT COUNT(*) FROM sys.fn_my_permissions(NULL,'SERVER') WHERE permission_name='CONTROL SERVER') AS server_control`),[{broad_execute:0,server_control:0}]);
});

test('installations with the original role names still connect', async () => {
  const rename = (from,to) => admin.request().batch(`ALTER ROLE ${from} WITH NAME = ${to}`);
  for (const role of ['read','write']) {
    await rename(databaseRole[role],`techhealth_${role}`);
    try {
      await (await connect(role)).close();
    } finally {
      await rename(`techhealth_${role}`,databaseRole[role]);
    }
  }
});

test('read request cancellation, timeout, and pool reuse',async () => {
  const sample = "WAITFOR DELAY '00:00:09'; SELECT 1 AS available";
  const request = reader.request();
  const running = request.query(sample);
  const cancellation = setTimeout(() => request.cancel(),125);
  try {
    await assert.rejects(running,{code:'ECANCEL'});
  } finally {
    clearTimeout(cancellation);
  }
  const short = await connect('read',target(),300);
  try {
    await assert.rejects(via(short,sample),{code:'ETIMEOUT'});
    assert.deepEqual(await via(short,'SELECT 1 AS available'),[{available:1}]);
  } finally {
    await short.close();
  }
});
