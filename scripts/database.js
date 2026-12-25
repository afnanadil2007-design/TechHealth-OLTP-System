import { readFile } from 'node:fs/promises';
import { connect, databaseRole, errorCode, ident, roleLogin, sql, target } from '../app/database.js';
import { batches } from './batches.js';

const install = ['00-schemas.sql', 'oltp/01-tables.sql', 'oltp/02-programmability.sql',
  'dw/01-model.sql', 'etl/01-refresh.sql', 'analytics/01-views.sql'];
const editable = {GeoLocation:'location_id',Customers:'user_id',Products:'product_key',Coaches:'coach_id',
  Coach_Customer:'id',Devices:'device_id',HealthMetrics:'record_id',Sales:'sale_id',Service_Tickets:'ticket_id'};

async function runFile(connection, file) {
  const source = await readFile(new URL(`../sql/${file}`, import.meta.url), 'utf8');
  for (const [index, batch] of batches(source).entries()) {
    try {
      await connection.request().batch(batch);
    } catch (error) {
      throw new Error(`${file} batch ${index + 1} failed (${errorCode(error)}).`, { cause: error });
    }
  }
}

async function atomic(pool, work) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await work(transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

async function setup() {
  const database = target();
  if (process.env.TH_SETUP_TARGET !== database) throw new Error('TH_SETUP_TARGET must match TH_DB exactly.');
  for (const role of ['READ', 'WRITE']) {
    const password = process.env[`TH_${role}_PASSWORD`];
    if (!password || !/^[\x21-\x7e]{20,100}$/.test(password)) {
      throw new Error(`Set TH_${role}_PASSWORD to 20–100 printable non-space ASCII characters.`);
    }
  }
  if (process.env.TH_READ_PASSWORD === process.env.TH_WRITE_PASSWORD) throw new Error('Use distinct SQL runtime passwords.');

  const master = await connect('admin', 'master', 60000);
  try {
    const { recordset: [state] } = await master.request()
      .input('db', sql.NVarChar(128), database)
      .input('reader', sql.NVarChar(128), roleLogin('read'))
      .input('writer', sql.NVarChar(128), roleLogin('write'))
      .query(`SELECT CONVERT(int,SERVERPROPERTY('ProductMajorVersion')) AS version, DB_ID(@db) AS existing,
        SUSER_ID(@reader) AS reader_id,SUSER_ID(@writer) AS writer_id,
        CONVERT(nvarchar(128),SERVERPROPERTY('ProductVersion')) AS build,
        CONVERT(nvarchar(128),SERVERPROPERTY('Edition')) AS edition`);
    if (state.version < 16 || state.version == null) throw new Error('SQL Server 2022 or later is required.');
    if (state.existing !== null || state.reader_id !== null || state.writer_id !== null) {
      throw new Error('Target database or runtime login exists. Setup only installs a new target.');
    }
    console.log(`SQL Server ${state.build} | ${state.edition}`);
    await master.request().batch(`CREATE DATABASE ${ident(database)}`);
    await master.request().batch(`ALTER DATABASE ${ident(database)} SET COMPATIBILITY_LEVEL = 160;
      ALTER DATABASE ${ident(database)} SET ALLOW_SNAPSHOT_ISOLATION ON;
      ALTER DATABASE ${ident(database)} SET READ_COMMITTED_SNAPSHOT ON;`);
    for (const role of ['read', 'write']) {
      await master.request().input('login', sql.NVarChar(128), roleLogin(role))
        .input('password', sql.NVarChar(128), process.env[`TH_${role.toUpperCase()}_PASSWORD`])
        .input('database', sql.NVarChar(128), database)
        .query(`DECLARE @ddl nvarchar(1000) = N'CREATE LOGIN ' + QUOTENAME(@login) + N' WITH PASSWORD = '
          + QUOTENAME(@password,'''') + N', DEFAULT_DATABASE = ' + QUOTENAME(@database) + N', CHECK_POLICY = ON';
          EXEC sys.sp_executesql @ddl;`);
    }
  } finally {
    await master.close();
  }
  const pool = await connect('admin', database, 60000);
  try {
    await atomic(pool, async connection => {
      for (const file of install) await runFile(connection, file);
      await connection.request().batch(`
        CREATE ROLE ${databaseRole.read} AUTHORIZATION dbo;
        CREATE ROLE ${databaseRole.write} AUTHORIZATION dbo;
        CREATE USER ${ident(roleLogin('read'))} FOR LOGIN ${ident(roleLogin('read'))};
        CREATE USER ${ident(roleLogin('write'))} FOR LOGIN ${ident(roleLogin('write'))};
        ALTER ROLE ${databaseRole.read} ADD MEMBER ${ident(roleLogin('read'))};
        ALTER ROLE ${databaseRole.write} ADD MEMBER ${ident(roleLogin('write'))};
        GRANT SELECT ON SCHEMA::oltp TO ${databaseRole.read};
        GRANT SELECT ON SCHEMA::dw TO ${databaseRole.read};
        GRANT SELECT ON etl.LoadRun TO ${databaseRole.read};
        GRANT SELECT ON etl.Installation TO ${databaseRole.read},${databaseRole.write};
        GRANT EXECUTE ON etl.RefreshWarehouse TO ${databaseRole.write};
        GRANT EXECUTE ON oltp.ResolveServiceTickets TO ${databaseRole.write};
        CREATE TABLE etl.DemoSeed (seed_id int CONSTRAINT PK_DemoSeed PRIMARY KEY);
      `);
      for (const [table,key] of Object.entries(editable)) {
        const { recordset } = await connection.request().input('table', sql.NVarChar(128), `oltp.${table}`).query(`
          SELECT c.name FROM sys.columns AS c
          WHERE c.object_id = OBJECT_ID(@table) AND c.is_identity = 0 AND c.is_computed = 0
            AND NOT EXISTS (
              SELECT 1 FROM sys.indexes AS i JOIN sys.index_columns AS ic
                ON ic.object_id=i.object_id AND ic.index_id=i.index_id
              WHERE i.is_primary_key = 1 AND ic.object_id=c.object_id AND ic.column_id=c.column_id
            ) AND NOT (@table=N'oltp.Products' AND c.name=N'product_id')`);
        const object = `oltp.${ident(table)}`;
        const columns = recordset.map(c => ident(c.name)).join(',');
        // Sales can be inserted; corrections and deletes require a DBA-approved SQL workflow.
        const mutation = table === 'Sales' ? 'INSERT' : 'INSERT, DELETE';
        await connection.request().batch(`GRANT ${mutation} ON ${object} TO ${databaseRole.write};
          ${table === 'Sales' ? '' : `GRANT UPDATE ON ${object} (${columns}) TO ${databaseRole.write};
            GRANT SELECT ON ${object} (${ident(key)}) TO ${databaseRole.write};`}`);
      }
      await connection.request().batch('INSERT etl.Installation (version) VALUES (1);');
    });
    console.log(`Installed ${database} at compatibility level 160.`);
  } finally {
    await pool.close();
  }
}

async function seed() {
  const pool = await connect('admin');
  try {
    await atomic(pool, async connection => {
      await connection.request().batch(`
        IF NOT EXISTS (SELECT 1 FROM etl.Installation WHERE version = 1)
            THROW 51201, 'Install TechHealth first.', 1;
        IF EXISTS (SELECT 1 FROM etl.DemoSeed) OR EXISTS (SELECT 1 FROM oltp.HealthMetricsAudit)
          OR ${Object.keys(editable).map(table => `EXISTS (SELECT 1 FROM oltp.${ident(table)})`).join(' OR ')}
            THROW 51202, 'Seed only runs once against an empty installation.', 1;
        INSERT etl.DemoSeed (seed_id) VALUES (1);
      `);
      await runFile(connection, 'oltp/03-demo.sql');
    });
    console.log(`Seeded ${target()} with synthetic demo data.`);
  } finally {
    await pool.close();
  }
}

async function execute(command) {
  if (command === 'setup') return setup();
  if (command === 'seed') return seed();
  if (!['etl', 'verify', 'probe'].includes(command)) throw new Error('Use db -- setup, seed, etl, verify or probe.');
  const pool = await connect(command === 'probe' ? 'admin' : command === 'etl' ? 'write' : 'read',
    command === 'probe' ? 'master' : target(), 30000);
  try {
    if (command === 'verify') {
      await runFile(pool, 'analytics/02-exercises.sql');
      await runFile(pool, 'tests/01-snapshot.sql');
      const data = await pool.request().query(`
        SELECT TOP (1) * FROM etl.LoadRun WHERE status='Succeeded' ORDER BY run_id DESC;
        SELECT * FROM dw.SalesMonth ORDER BY month_start;`);
      if (!data.recordsets[0].length) throw new Error('No successful warehouse load.');
      console.log(JSON.stringify(data.recordsets));
    } else if (command === 'etl') {
      console.log(JSON.stringify((await pool.request().execute('etl.RefreshWarehouse')).recordset));
    } else {
      await pool.request().query('SELECT 1');
      console.log('SQL Server reachable.');
    }
  } finally {
    await pool.close();
  }
}

execute(process.argv[2]).catch(error => {
  console.error(error.code ? `Database operation failed (${errorCode(error)}).` : error.message);
  process.exitCode = 1;
});
