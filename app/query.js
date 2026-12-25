import { Problem } from './catalog.js';
import { sql } from './database.js';
import { compileSelect, rowLimit } from './select.js';

const select = (object, order) => `SELECT TOP (101) * FROM ${object} ORDER BY ${order}`;
export const examples = {
  sales: {
    label: 'Sales with product names',
    text: `SELECT TOP (101) f.sale_id, d.calendar_date, p.product_name, f.quantity, f.total_amount
FROM dw.FactSales AS f JOIN dw.DimProduct AS p ON p.product_key=f.product_key
JOIN dw.DimDate AS d ON d.date_key=f.sale_date_key
ORDER BY d.calendar_date,f.sale_id`,
  },
  category: {
    label: 'Net sales by category',
    text: `SELECT TOP (101) product_category,SUM(net_sales) AS net_sales
FROM dw.CategoryMonth GROUP BY product_category ORDER BY net_sales DESC,product_category`,
  },
  running: {
    label: 'Running sales total',
    text: `WITH monthly AS (SELECT month_start,net_sales FROM dw.SalesMonth)
SELECT TOP (101) month_start,net_sales,
  SUM(net_sales) OVER (ORDER BY month_start ROWS UNBOUNDED PRECEDING) AS cumulative_sales
FROM monthly ORDER BY month_start`,
  },
};

export const compileQuery = (text,metadata) => compileSelect(text,metadata);

// SQL Server messages for statements it refuses. They describe the query, not the connection.
function explained(failure) {
  const error = failure.precedingErrors?.[0] ?? failure;
  if (failure.code === 'EREQUEST' && error.number > 0 && error.class >= 11 && error.class <= 16 && ![229,230,1205].includes(error.number)) {
    return new Problem(400,`SQL Server rejected the query: ${error.message.replace(/\s+/g,' ').slice(0,240)}`);
  }
  return failure;
}

const unicode = value => /[^\x20-\x7e]/.test(value);
const typed = ({value}) => `${unicode(value) ? 'nvarchar' : 'varchar'}(${Math.max(value.length,1)})`;

// Compiles the statement on SQL Server without running it. Catches grouping and type errors before approval.
export async function describeQuery(pool,compiled) {
  const request = pool.request().input('tsql',sql.NVarChar(sql.MAX),compiled.statement)
    .input('params',sql.NVarChar(sql.MAX),compiled.parameters.map(item => `@${item.name} ${typed(item)}`).join(', ') || null);
  try {
    const { recordset } = await request.execute('sys.sp_describe_first_result_set');
    return recordset.filter(col => !col.is_hidden).map(col => ({ name:col.name,type:col.system_type_name }));
  } catch (error) {
    throw explained(error);
  }
}

export async function runQuery(request,compiled) {
  for (const { name,value } of compiled.parameters) {
    request.input(name,(unicode(value) ? sql.NVarChar : sql.VarChar)(Math.max(value.length,1)),value);
  }
  const start = performance.now();
  try {
    const { recordset } = await request.query(compiled.statement);
    return { columns:Object.keys(recordset.columns),rows:recordset.slice(0,rowLimit - 1),
      truncated:recordset.length >= rowLimit,durationMs:Math.round(performance.now() - start) };
  } catch (error) {
    throw explained(error);
  }
}

const analytics = [
  ['sales','Sales by month','Net sales · demo currency','dw.SalesMonth','month_start'],
  ['categories','Product categories','Net sales · demo currency','dw.CategoryMonth','month_start,product_category'],
  ['tickets','Support tickets','Ticket count','dw.TicketMonth','month_start,ticket_status'],
  ['activity','Activity by customer-month','Mean daily steps','dw.ActivityMonth','month_start'],
];

export async function dashboard(pool, month) {
  if (month && !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new Problem(400,'Enter a month from 2000 to 2099.');
  return Promise.all(analytics.map(async ([id,title,units,object,order]) => {
    const { recordset } = await pool.request().input('month',sql.Date,month ? `${month}-01` : null)
      .query(select(object,order).replace(' ORDER BY', ' WHERE (@month IS NULL OR month_start=@month) ORDER BY'));
    return {id,title,units,rows:recordset.slice(0,100),more:recordset.length > 100};
  }));
}
