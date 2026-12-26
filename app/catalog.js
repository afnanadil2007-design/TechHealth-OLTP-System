import { ident, sql } from './database.js';

const business = ['GeoLocation','Customers','Products','Coaches','Coach_Customer','Devices','HealthMetrics','Sales','Service_Tickets'];
const dimensions = ['Date','Customer','Product','Coach','Device','Location'].map(x => `Dim${x}`);
const facts = ['Sales','HealthMetrics','Devices','ServiceTickets','CoachAssignment'].map(x => `Fact${x}`);
const views = {
  'oltp.MultinationalSalesSummary': ['region','product_id'],
  'oltp.UserHealthSummary': ['user_id','month_date'],
  'dw.SalesMonth': ['month_start'],
  'dw.CategoryMonth': ['month_start','product_category'],
  'dw.TicketMonth': ['month_start','ticket_status'],
  'dw.ActivityMonth': ['month_start'],
};
const objects = new Set([...business, 'HealthMetricsAudit'].map(x => `oltp.${x}`)
  .concat([...dimensions,...facts].map(x => `dw.${x}`), Object.keys(views), 'etl.LoadRun'));

// Business keys shared across layers and view grains. SQL Server has no foreign key for these, so they
// are listed by hand from docs/model.md. `one` marks a pair with at most one match on each side.
const link = (child,parent,column,one = false,parentColumn = column) =>
  ({child,parent,one,pairs:[{child:column,parent:parentColumn}]});
export const businessLinks = [
  link('dw.DimCustomer','oltp.Customers','user_id',true), link('dw.DimProduct','oltp.Products','product_id',true),
  link('dw.DimCoach','oltp.Coaches','coach_id',true), link('dw.DimDevice','oltp.Devices','device_id',true),
  link('dw.DimLocation','oltp.GeoLocation','location_id',true), link('dw.FactSales','oltp.Sales','sale_id',true),
  link('dw.FactHealthMetrics','oltp.HealthMetrics','record_id',true),
  link('dw.FactServiceTickets','oltp.Service_Tickets','ticket_id',true),
  link('dw.FactCoachAssignment','oltp.Coach_Customer','assignment_id',true,'id'),
  link('oltp.UserHealthSummary','oltp.Customers','user_id'), link('oltp.HealthMetricsAudit','oltp.Customers','user_id'),
  link('oltp.HealthMetricsAudit','oltp.HealthMetrics','record_id'),
  link('oltp.MultinationalSalesSummary','oltp.Products','product_id'),
  link('dw.ActivityMonth','dw.SalesMonth','month_start',true),
  link('dw.CategoryMonth','dw.SalesMonth','month_start'), link('dw.TicketMonth','dw.SalesMonth','month_start'),
  link('dw.CategoryMonth','dw.ActivityMonth','month_start'), link('dw.TicketMonth','dw.ActivityMonth','month_start'),
];

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const quoteName = name => name.split('.').map(ident).join('.');
export const rows = async (pool, statement) => (await pool.request().query(statement)).recordset;

export async function catalog(pool) {
  const { recordsets: [columns, links] } = await pool.request().query(`
    SELECT s.name+'.'+o.name AS table_name, c.name, t.name AS type, c.max_length,
      c.precision,c.scale,c.is_nullable,c.is_identity,c.is_computed,
      IIF(c.default_object_id=0,0,1) AS has_default, ic.key_ordinal AS pk_order,
      k.name AS primary_key
    FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id=o.schema_id
    JOIN sys.columns AS c ON c.object_id=o.object_id
    JOIN sys.types AS t ON t.user_type_id=c.user_type_id
    LEFT JOIN sys.key_constraints AS k ON k.parent_object_id=o.object_id AND k.type='PK'
    LEFT JOIN sys.index_columns AS ic ON ic.object_id=o.object_id AND ic.index_id=k.unique_index_id
        AND ic.column_id=c.column_id
    WHERE s.name IN ('oltp','dw','etl') AND o.type IN ('U','V')
    ORDER BY s.name,o.name,c.column_id;

    SELECT f.name,f.is_disabled,f.is_not_trusted,ps.name+'.'+p.name AS child,rs.name+'.'+r.name AS parent,
      pc.name AS child_column,rc.name AS parent_column,fc.constraint_column_id AS ordinal
    FROM sys.foreign_keys AS f JOIN sys.foreign_key_columns AS fc ON fc.constraint_object_id=f.object_id
    JOIN sys.tables AS p ON p.object_id=f.parent_object_id JOIN sys.schemas AS ps ON ps.schema_id=p.schema_id
    JOIN sys.tables AS r ON r.object_id=f.referenced_object_id JOIN sys.schemas AS rs ON rs.schema_id=r.schema_id
    JOIN sys.columns AS pc ON pc.object_id=p.object_id AND pc.column_id=fc.parent_column_id
    JOIN sys.columns AS rc ON rc.object_id=r.object_id AND rc.column_id=fc.referenced_column_id
    WHERE ps.name IN ('oltp','dw','etl') AND rs.name IN ('oltp','dw','etl')
    ORDER BY child,f.name,fc.constraint_column_id;`);
  const tables = new Map();
  for (const { table_name: name, ...column } of columns) {
    if (!objects.has(name)) continue;
    if (!tables.has(name)) {
      const short = name.split('.')[1];
      const kind = Object.hasOwn(views, name) ? 'View' : dimensions.includes(short) ? 'Dimension' :
        facts.includes(short) ? 'Fact' : name === 'etl.LoadRun' ? 'Load history' : 'Table';
      tables.set(name, { name, kind, columns: [], key: views[name] ?? [],
        capability: short === 'Sales' ? 'append' : name.startsWith('oltp.') && business.includes(short) ? 'crud' : 'read' });
    }
    const table = tables.get(name);
    table.columns.push(column);
  }
  for (const table of tables.values()) {
    if (table.kind !== 'View') {
      table.key = table.columns.filter(c => c.pk_order).sort((a, b) => a.pk_order - b.pk_order).map(c => c.name);
    }
    if (!table.key.length) throw new Error('Catalog object has no stable sort key.');
  }
  const relationships = new Map();
  for (const edge of links) {
    if (!tables.has(edge.child) || !tables.has(edge.parent)) continue;
    const key = `${edge.child}.${edge.name}`;
    if (!relationships.has(key)) relationships.set(key, {
      name: edge.name, child: edge.child, parent: edge.parent, trusted: !edge.is_disabled && !edge.is_not_trusted, pairs: [],
    });
    relationships.get(key).pairs.push({ child: edge.child_column, parent: edge.parent_column });
  }
  return { tables: Array.from(tables.values()), relationships: Array.from(relationships.values()) };
}

export function getTable(metadata, name) {
  const table = metadata.tables.find(item => item.name === name);
  if (!table) throw new Problem(404, 'Unknown table or view.');
  return table;
}

export async function page(pool, table, params) {
  const offset = Number(params.get('offset') ?? 0);
  const prefix = params.get('prefix') ?? '';
  const sort = params.get('sort') ?? table.key[0];
  const direction = params.get('direction') ?? 'asc';
  if (!Number.isInteger(offset) || offset < 0 || offset > 100000 ||
      !/^[ -~]{0,64}$/.test(prefix) || !table.columns.some(col => col.name === sort) ||
      !['asc','desc'].includes(direction)) throw new Problem(400, 'Invalid table filters.');
  const order = [`${ident(sort)} ${direction}`, ...table.key.filter(k => k !== sort).map(ident)];
  const request = pool.request().input('offset', sql.Int, offset).input('prefix', sql.VarChar(64), prefix);
  const { recordset } = await request.query(`SELECT ${table.columns.map(c => ident(c.name)).join(',')}
    FROM ${quoteName(table.name)}
    WHERE @prefix = '' OR LEFT(CONVERT(varchar(128),${ident(table.key[0])}),LEN(@prefix))=@prefix
    ORDER BY ${order.join(',')} OFFSET @offset ROWS FETCH NEXT 26 ROWS ONLY;`);
  return { rows: recordset.slice(0,25), more: recordset.length > 25, offset };
}

const fields = {
  'oltp.GeoLocation': ['city','state','country'],
  'oltp.Customers': ['user_id','age','gender','occupation','income_bracket','registration_date','subscription_type','location_id'],
  'oltp.Products': ['product_id','product_name','product_category'],
  'oltp.Coaches': ['coach_id','first_name','last_name','specialization','experience_years','certification','region','contact_email','contact_number'],
  'oltp.Coach_Customer': ['coach_id','user_id','start_date','end_date'],
  'oltp.Devices': ['device_id','user_id','device_type','purchase_date','last_sync_date','firmware_version','battery_life_days',
    'sync_frequency_daily','active_hours_daily','total_steps_recorded','total_workouts_recorded','sleep_tracking_enabled',
    'heart_rate_monitoring_enabled','gps_enabled','notification_enabled','device_status'],
  'oltp.HealthMetrics': ['record_id','user_id','month_date','avg_heart_rate','avg_resting_heart_rate','avg_daily_steps',
    'avg_sleep_hours','avg_deep_sleep_hours','avg_daily_calories','avg_exercise_minutes','avg_stress_level','avg_blood_oxygen',
    'total_active_days','workout_frequency','achievement_rate'],
  'oltp.Sales': ['sale_id','user_id','sale_date','product_id','unit_price','quantity','discount_applied','payment_method',
    'subscription_plan','sales_channel','region','sales_rep_id'],
  'oltp.Service_Tickets': ['ticket_id','user_id','device_id','issue_description','ticket_status','creation_date','resolution_date'],
};

export function writableField(table, col, action) {
  return fields[table.name]?.includes(col.name) && (action === 'create' ||
    (!col.pk_order && !(table.name === 'oltp.Products' && col.name === 'product_id')));
}

export function bind(request, name, col, value) {
  const invalid = () => new Problem(400, `Invalid value for ${col.name}.`);
  if (value === null && !col.is_nullable) throw invalid();
  let type;
  let converted = value;
  switch (col.type) {
    case 'varchar':
    case 'char':
      type = col.type === 'char' ? sql.Char(col.max_length) : sql.VarChar(col.max_length);
      if (value !== null && (typeof value !== 'string' || !value.trim() ||
          !/^[ -~]+$/.test(value) || value.length > col.max_length)) throw invalid();
      break;
    case 'int':
    case 'bigint':
      type = col.type === 'int' ? sql.Int : sql.BigInt;
      if (value !== null) {
        if (!['number','string'].includes(typeof value) || !/^-?\d{1,19}$/.test(String(value)) ||
            (typeof value === 'number' && !Number.isSafeInteger(value))) throw invalid();
        const integer = BigInt(value);
        const bound = col.type === 'int' ? 2147483648n : 9223372036854775808n;
        if (integer < -bound || integer >= bound) throw invalid();
        converted = col.type === 'int' ? Number(integer) : integer;
      }
      break;
    case 'decimal':
      type = sql.Decimal(col.precision,col.scale);
      if (value !== null) {
        const decimal = ['number','string'].includes(typeof value) && /^-?(\d+)(?:\.(\d+))?$/.exec(String(value));
        if (!decimal || decimal[1].length > col.precision - col.scale ||
            (decimal[2]?.length ?? 0) > col.scale) throw invalid();
        converted = Number(value);
      }
      break;
    case 'date':
      type = sql.Date;
      if (value !== null) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw invalid();
        converted = new Date(`${value}T00:00:00Z`);
        if (!Number.isFinite(+converted) || converted.toISOString().slice(0,10) !== value) throw invalid();
      }
      break;
    case 'bit':
      type = sql.Bit;
      if (value !== null && typeof value !== 'boolean') throw invalid();
      break;
    default:
      throw invalid();
  }
  request.input(name,type,converted);
}
