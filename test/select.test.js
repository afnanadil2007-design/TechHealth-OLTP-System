import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileSelect } from '../app/select.js';
import { metadata } from './schema-fixture.js';

const compile = text => compileSelect(text,metadata);
const rejects = (text,pattern) => assert.throws(() => compile(text),error => {
  assert.equal(error.status,400,`${text}: ${error.stack}`);
  if (pattern) assert.match(error.message,pattern);
  return true;
},text);

test('customer ranking compiles to a canonical, bounded statement with a verified join',() => {
  const query = compile(`select top 2 c.user_id, sum(f.total_amount) net_sales
    from dw.factsales f join dw.dimcustomer c on f.customer_key = c.customer_key
    group by c.user_id order by net_sales desc;`);
  assert.equal(query.statement,`SELECT TOP (2) [c].[user_id], SUM([f].[total_amount]) AS [net_sales]
FROM [dw].[FactSales] AS [f]
INNER JOIN [dw].[DimCustomer] AS [c] ON [f].[customer_key] = [c].[customer_key]
GROUP BY [c].[user_id]
ORDER BY [net_sales] DESC`);
  assert.deepEqual(query.objects,['dw.DimCustomer','dw.FactSales']);
  assert.deepEqual(query.joins,[{ left:'dw.FactSales',right:'dw.DimCustomer',basis:'FK_FactSales_Customer' }]);
  assert.deepEqual(query.output,['user_id','net_sales']);
  assert.deepEqual(query.parameters,[]);
});

test('text and date literals become parameters and never reach the statement',() => {
  const query = compile(`SELECT s.sale_id FROM oltp.Sales AS s
    WHERE s.sale_date >= '2025-01-01' AND s.sale_date < '2025-02-01'
      AND (s.region = 'O''Brien''; DROP TABLE oltp.Sales --' OR s.region = '2025-01-01')`);
  assert.deepEqual(query.parameters,[{ name:'p0',value:'2025-01-01' },{ name:'p1',value:'2025-02-01' },
    { name:'p2',value:"O'Brien'; DROP TABLE oltp.Sales --" }]);
  assert.doesNotMatch(query.statement,/DROP|2025|Brien/);
  assert.match(query.statement,/\(\[s\]\.\[region\] = @p2 OR \[s\]\.\[region\] = @p0\)/);
});

test('the server keeps the smaller of the requested and enforced row limit',() => {
  assert.match(compile('SELECT TOP (5000) sale_id FROM oltp.Sales').statement,/^SELECT TOP \(101\)/);
  assert.match(compile('SELECT TOP 7 sale_id FROM oltp.Sales').statement,/^SELECT TOP \(7\)/);
  assert.match(compile('SELECT DISTINCT region FROM oltp.Sales').statement,/^SELECT DISTINCT TOP \(101\)/);
  rejects('SELECT TOP 10 PERCENT sale_id FROM oltp.Sales');
  rejects('SELECT TOP 0 sale_id FROM oltp.Sales');
});

test('a plain table read keeps its stable key order',() => {
  assert.equal(compile('select Sale_id, quantity from OLTP.sales order by quantity DESC').statement,
    'SELECT TOP (101) [sale_id], [quantity]\nFROM [oltp].[Sales]\nORDER BY [quantity] DESC, [sale_id]');
  assert.match(compile('SELECT sale_id AS id FROM oltp.Sales ORDER BY id').statement,/ORDER BY \[id\]$/);
  assert.match(compile('SELECT * FROM dw.SalesMonth').statement,
    /^SELECT TOP \(101\) \[month_start\], \[sale_rows\], \[units\], \[net_sales\]\nFROM \[dw\]\.\[SalesMonth\]\nORDER BY \[month_start\]$/);
});

test('filters, grouping, CASE, date parts, CTEs and windows are preserved',() => {
  const query = compile(`WITH monthly AS (
      SELECT d.month_start, p.product_category, SUM(f.total_amount) AS net_sales
      FROM dw.FactSales f JOIN dw.DimDate d ON d.date_key=f.sale_date_key
      JOIN dw.DimProduct p ON p.product_key=f.product_key
      GROUP BY d.month_start, p.product_category HAVING COUNT(*) > 0)
    SELECT YEAR(month_start) AS sale_year, product_category, net_sales,
      ROW_NUMBER() OVER (PARTITION BY month_start ORDER BY net_sales DESC) AS position,
      SUM(net_sales) OVER (ORDER BY month_start ROWS UNBOUNDED PRECEDING) AS running,
      CASE WHEN net_sales >= 100 THEN 'High' ELSE 'Low' END AS band
    FROM monthly WHERE NOT product_category IN ('Accessory') AND net_sales BETWEEN 1 AND 1000.50
      AND product_category LIKE 'D%' AND month_start IS NOT NULL`).statement;
  for (const part of ['WITH [monthly] AS (','HAVING COUNT(*) > 0','YEAR([month_start]) AS [sale_year]',
    'ROW_NUMBER() OVER (PARTITION BY [month_start] ORDER BY [net_sales] DESC) AS [position]',
    'ROWS UNBOUNDED PRECEDING','CASE WHEN [net_sales] >= 100 THEN @p2 ELSE @p3 END AS [band]',
    'NOT [product_category] IN (@p0)','BETWEEN 1 AND 1000.50','LIKE @p1','IS NOT NULL']) assert.ok(query.includes(part),`${part}\n${query}`);
});

test('operator precedence survives the rewrite',() => {
  assert.match(compile('SELECT (unit_price - 1) * -quantity / 2 AS x FROM oltp.Sales WHERE (quantity = 1 OR quantity = 2) AND quantity < 9').statement,
    /\(\[unit_price\] - 1\) \* -\[quantity\] \/ 2 AS \[x\][^]*WHERE \(\[quantity\] = 1 OR \[quantity\] = 2\) AND \[quantity\] < 9/);
  assert.match(compile('SELECT quantity - (1 - 2) AS x FROM oltp.Sales').statement,/\[quantity\] - \(1 - 2\) AS/);
  assert.doesNotMatch(compile('SELECT - - quantity AS x FROM oltp.Sales').statement,/--/);
});

test('joins need a catalog foreign key, with every column of a composite key',() => {
  const composite = compile(`SELECT t.ticket_id,d.device_type FROM oltp.Service_Tickets t
    LEFT JOIN oltp.Devices d ON d.device_id=t.device_id AND d.user_id=t.user_id`);
  assert.equal(composite.joins[0].basis,'FK_Tickets_DeviceOwner');
  assert.match(composite.statement,/LEFT JOIN/);
  rejects(`SELECT t.ticket_id FROM oltp.Service_Tickets t JOIN oltp.Devices d ON d.device_id=t.device_id`,/device_id.*user_id/);
  rejects(`SELECT f.sale_id FROM dw.FactSales f JOIN dw.DimCustomer c ON f.product_key=c.customer_key`,/customer_key/);
  rejects(`SELECT f.sale_id FROM dw.FactSales f JOIN dw.DimCustomer c ON 1=1`,/foreign key/);
  rejects(`SELECT f.sale_id FROM dw.FactSales f JOIN dw.DimCustomer c ON f.customer_key=c.customer_key OR 1=1`,/foreign key/);
  rejects(`SELECT f.sale_id FROM dw.FactSales f JOIN oltp.Coaches c ON f.region=c.region`,/relationship/);
  const layers = compile('SELECT s.sale_id FROM oltp.Sales s LEFT JOIN dw.FactSales f ON f.sale_id=s.sale_id WHERE f.sale_id IS NULL');
  assert.equal(layers.joins[0].basis,'Shared business key');
});

test('an aggregate over a multiplied parent row carries a review note',() => {
  const risky = compile(`SELECT SUM(s.total_amount) AS total FROM oltp.Customers c
    JOIN oltp.Sales s ON s.user_id=c.user_id JOIN oltp.Devices d ON d.user_id=c.user_id`);
  assert.match(risky.notes.join(),/more than once/);
  assert.deepEqual(compile(`SELECT SUM(f.total_amount) AS total FROM dw.DimCustomer c
    JOIN dw.FactSales f ON f.customer_key=c.customer_key`).notes,[]);
});

test('averaging whole numbers carries a review note until it is cast',() => {
  assert.match(compile('SELECT AVG(f.resolution_days) AS days FROM dw.FactServiceTickets f').notes.join(),/resolution_days.*whole number/);
  assert.deepEqual(compile('SELECT AVG(CAST(f.resolution_days AS decimal(9,2))) AS days FROM dw.FactServiceTickets f').notes,[]);
  assert.deepEqual(compile('SELECT AVG(f.total_amount) AS mean FROM dw.FactSales f').notes,[]);
});

test('writes, extra statements, server features and unknown names are rejected',() => {
  for (const text of [
    '', '   ', ';', 'SELECT', 'UPDATE oltp.Sales SET quantity=0','DELETE FROM oltp.Sales','INSERT oltp.Sales DEFAULT VALUES',
    'MERGE oltp.Sales AS t USING oltp.Sales AS s ON 1=1 WHEN MATCHED THEN DELETE;','DROP TABLE oltp.Sales','TRUNCATE TABLE oltp.Sales',
    'ALTER TABLE oltp.Sales ADD x int','CREATE TABLE oltp.x (id int)','EXEC etl.RefreshWarehouse',"EXEC('SELECT 1')",
    'EXECUTE AS USER = \'dbo\'','DECLARE @x int = 1','GRANT SELECT ON oltp.Sales TO public','WAITFOR DELAY \'00:00:09\'',
    'SELECT * INTO oltp.Sample FROM oltp.Sales','SELECT sale_id FROM oltp.Sales; DROP TABLE oltp.Sales',
    'SELECT sale_id FROM oltp.Sales;;','SELECT sale_id FROM oltp.Sales DROP TABLE oltp.Sales',
    'SELECT * FROM oltp.Sales\nGO','SELECT sale_id FROM oltp.Sales -- hidden','SELECT sale_id /* x */ FROM oltp.Sales',
    'WITH x AS (DELETE FROM oltp.Sales) SELECT * FROM x','WITH x AS (SELECT sale_id FROM oltp.Sales) DELETE FROM x',
    'SELECT * FROM sys.tables','SELECT * FROM INFORMATION_SCHEMA.TABLES','SELECT * FROM etl.Installation','SELECT * FROM etl.DemoSeed',
    'SELECT * FROM other.Sales','SELECT * FROM Sales','SELECT * FROM master.dbo.Sales','SELECT * FROM [srv].[master].[dbo].[x]',
    'SELECT * FROM #temp','SELECT * FROM @table',
    "SELECT * FROM OPENROWSET('SQLNCLI','x','SELECT 1')","SELECT * FROM OPENQUERY(srv,'SELECT 1')",
    "SELECT * FROM OPENDATASOURCE('x','y').a.b.c","SELECT * FROM OPENROWSET(BULK '/etc/passwd', SINGLE_CLOB) AS x",
    'SELECT @@VERSION AS v FROM oltp.Sales','SELECT USER_NAME() AS v FROM oltp.Sales','SELECT GETDATE() FROM oltp.Sales',
    "SELECT OBJECT_ID('x') AS v FROM oltp.Sales","SELECT HAS_DBACCESS('master') AS v FROM oltp.Sales",
    'SELECT oltp.CalculateWellnessScore(1,1,1) AS v FROM oltp.Sales','SELECT sys.fn_my_permissions(1,2) AS v FROM oltp.Sales',
    'SELECT missing FROM oltp.Sales','SELECT x.sale_id FROM oltp.Sales s','SELECT s.sale_id FROM oltp.Sales',
    'SELECT sale_id FROM oltp.Sales, oltp.Customers','SELECT s.sale_id FROM oltp.Sales s CROSS JOIN oltp.Customers c',
    'SELECT s.sale_id FROM oltp.Sales s CROSS APPLY oltp.Customers c',
    'SELECT sale_id FROM oltp.Sales UNION ALL SELECT user_id FROM oltp.Customers',
    'SELECT sale_id FROM oltp.Sales WHERE sale_id IN (SELECT sale_id FROM oltp.Sales)',
    'SELECT (SELECT 1) AS x FROM oltp.Sales','SELECT sale_id FROM (SELECT sale_id FROM oltp.Sales) AS x',
    'SELECT sale_id FROM oltp.Sales WITH (NOLOCK)','SELECT sale_id FROM oltp.Sales OPTION (MAXDOP 8)',
    'SELECT sale_id FROM oltp.Sales FOR JSON AUTO','SELECT sale_id FROM oltp.Sales FOR XML RAW',
    'SELECT quantity,QUANTITY FROM oltp.Sales','SELECT sale_id AS a, quantity AS A FROM oltp.Sales',
    'SELECT user_id FROM oltp.Sales s JOIN oltp.Customers c ON s.user_id=c.user_id','SELECT "sale_id" FROM oltp.Sales',
    'SELECT sale_id FROM oltp.Sales WHERE SUM(quantity) > 1','SELECT sale_id FROM oltp.Sales WHERE quantity',
    'SELECT quantity = 1 FROM oltp.Sales','SELECT SUM(SUM(quantity)) AS x FROM oltp.Sales',
    "SELECT sale_id FROM oltp.Sales WHERE region = 'open",'SELECT [sale_id FROM oltp.Sales','SELECT sale_id FROM oltp.Sales WHERE region = N\'x',
    'SELECT sale_id FROM oltp.Sales ORDER BY 1','SELECT sale\u200b_id FROM oltp.Sales','SELECT sale_id\u0000 FROM oltp.Sales',
    'WITH a AS (SELECT sale_id FROM a) SELECT * FROM a','WITH a AS (SELECT sale_id FROM oltp.Sales ORDER BY sale_id) SELECT * FROM a',
    'WITH a AS (SELECT sale_id FROM oltp.Sales), a AS (SELECT sale_id FROM oltp.Sales) SELECT * FROM a',
    "SELECT CAST(sale_id AS sql_variant) AS x FROM oltp.Sales",'SELECT CAST(sale_id AS varchar(max)) AS x FROM oltp.Sales',
    'SELECT DATEADD(evil,1,sale_date) AS x FROM oltp.Sales',
  ]) rejects(text);
});

test('resource bounds stop oversized and deeply nested input quickly',() => {
  rejects(`SELECT sale_id FROM oltp.Sales WHERE quantity = 1${' '.repeat(4000)}`,/4,000/);
  const started = performance.now();
  rejects(`SELECT ${'('.repeat(1500)}1${')'.repeat(1500)} AS x FROM oltp.Sales`,/nested/);
  rejects(`SELECT ${'-'.repeat(1)}${' -'.repeat(1500)}1 AS x FROM oltp.Sales`,/nested/);
  rejects(`SELECT sale_id FROM oltp.Sales WHERE ${'NOT '.repeat(900)} quantity = 1`,/nested/);
  assert.ok(performance.now() - started < 1000);
});

test('rejection messages tell the author what to change',() => {
  rejects('DELETE FROM oltp.Sales',/Only one SELECT/);
  rejects('SELECT missing FROM oltp.Sales',/missing/);
  rejects('SELECT * FROM sys.tables',/sys\.tables/);
  rejects('SELECT sale_id FROM oltp.Sales; SELECT 1',/one statement/i);
  rejects("SELECT * FROM OPENROWSET('a','b','c')",/OPENROWSET/i);
});
