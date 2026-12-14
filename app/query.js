import { Problem, quoteName } from './catalog.js';
import { ident, sql } from './database.js';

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

export function compileQuery(input, metadata) {
  if (typeof input !== 'string' || input.length > 1600) throw new Problem(400,'Use at most 1,600 SQL characters.');
  const text = input.trim();
  const saved = Object.values(examples).find(example => example.text === text);
  if (saved) return saved.text;
  const column = '[A-Za-z_][A-Za-z0-9_]*';
  const pattern = new RegExp(`^SELECT\\s+(\\*|${column}(?:\\s*,\\s*${column})*)\\s+FROM\\s+(${column}\\.${column})(?:\\s+ORDER\\s+BY\\s+(${column})(?:\\s+(ASC|DESC))?)?$`,'i');
  const match = pattern.exec(text);
  if (!match) throw new Problem(400,'Use a saved example or SELECT columns FROM schema.object with optional ORDER BY.');
  const [,list,name,sort,direction] = match;
  const table = metadata.tables.find(item => item.name.toLowerCase() === name.toLowerCase());
  if (!table) throw new Problem(400,'Select an available table or view.');
  const known = new Map(table.columns.map(col => [col.name.toLowerCase(),col.name]));
  const fields = list === '*' ? table.columns.map(col => col.name) :
    list.split(',').map(field => known.get(field.trim().toLowerCase()));
  const sorted = sort && known.get(sort.toLowerCase());
  if (fields.some(field => !field) || (sort && !sorted) || fields.length !== new Set(fields).size) {
    throw new Problem(400,'Use distinct column names from the selected object.');
  }
  const order = table.key.filter(key => key !== sorted).map(ident);
  if (sorted) order.unshift(`${ident(sorted)} ${direction?.toUpperCase() ?? 'ASC'}`);
  return `SELECT TOP (101) ${fields.map(ident).join(', ')} FROM ${quoteName(table.name)} ORDER BY ${order.join(', ')}`;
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
