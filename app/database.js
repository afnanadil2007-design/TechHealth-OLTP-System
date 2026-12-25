import sql from 'mssql';

export { sql };

export function target() {
  const database = process.env.TH_DB ?? 'TechHealth';
  if (!/^TechHealth(?:_(?:Demo|Test)_[A-Za-z0-9]{1,32})?$/.test(database)) {
    throw new Error('Set TH_DB to TechHealth or a dedicated TechHealth_Demo_ / TechHealth_Test_ name.');
  }
  return database;
}

// Role names must differ from every roleLogin() value. SQL Server compares them case-insensitively,
// and logins, users and roles named TechHealth_read and techhealth_read would collide.
export const databaseRole = { read: 'techhealth_reader', write: 'techhealth_writer' };

export function roleLogin(role) {
  return `${target()}_${role}`;
}

export function ident(value) {
  return `[${value.replaceAll(']', ']]')}]`;
}

export async function connect(role, database = target(), timeout = 5000) {
  const server = process.env.TH_SQL_HOST ?? '127.0.0.1';
  const port = Number(process.env.TH_SQL_PORT ?? 11433);
  const trustServerCertificate = process.env.TH_SQL_TRUST_LOCAL === '1';
  if (trustServerCertificate && !['127.0.0.1', 'localhost', '::1'].includes(server)) {
    throw new Error('TH_SQL_TRUST_LOCAL is limited to loopback.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid TH_SQL_PORT.');
  const user = role === 'admin' ? process.env.TH_ADMIN_USER : roleLogin(role);
  const password = process.env[`TH_${role.toUpperCase()}_PASSWORD`];
  if (!user || !password) throw new Error(`Missing SQL credentials for ${role}.`);
  const pool = new sql.ConnectionPool({
    server, port, database, user, password, connectionTimeout: 5000, requestTimeout: timeout,
    options: { encrypt: true, trustServerCertificate, enableArithAbort: true, useUTC: true },
    pool: { min: 0, max: role === 'read' ? 4 : 2 },
  });
  pool.on('error', () => {}); // Request failures are handled without logging connection details.
  try {
    await pool.connect();
    if (role !== 'admin') {
      const { recordset: [state] } = await pool.request().query(`
        SELECT DB_NAME() AS db, ORIGINAL_LOGIN() AS login_name, USER_NAME() AS database_user,
          COALESCE(IS_ROLEMEMBER('${databaseRole[role]}'),IS_ROLEMEMBER('techhealth_${role}')) AS member, IS_ROLEMEMBER('db_owner') AS owner_role,
          IS_SRVROLEMEMBER('sysadmin') AS admin_role, HAS_PERMS_BY_NAME(DB_NAME(),'DATABASE','CONTROL') AS control_db,
          (SELECT MAX(version) FROM etl.Installation) AS version`);
      if (state.db !== target() || state.login_name !== user || state.database_user !== user ||
          state.member !== 1 || state.owner_role !== 0 || state.admin_role !== 0 || state.control_db !== 0 || state.version !== 1) {
        throw new Error('Runtime SQL identity or database installation did not match.');
      }
    }
    return pool;
  } catch (error) {
    await pool.close();
    throw error;
  }
}

export function errorCode(error) {
  return [error.code, error.number].filter(x => typeof x === 'number' || /^[A-Z_0-9]+$/.test(x ?? '')).join('/');
}
