import { ident } from './database.js';
import { bind, Problem, quoteName, writableField } from './catalog.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);

export async function write(pool, table, action, body) {
  if (table.capability === 'read' || (table.capability === 'append' && action !== 'create')) {
    throw new Problem(403, 'This operation is unavailable for the selected table.');
  }
  const request = pool.request();
  const { values, key } = body;
  const expected = action === 'delete' ? ['key'] : action === 'create' ? ['values'] : ['key','values'];
  if (Object.keys(body).length !== expected.length || expected.some(k => !record(body[k]))) {
    throw new Problem(400, 'Invalid write request.');
  }
  const columns = [];
  if (action !== 'delete') {
    for (const [field, value] of Object.entries(values)) {
      const col = table.columns.find(c => c.name === field);
      if (!col || !writableField(table,col,action)) throw new Problem(400, `Field is unavailable for this operation.`);
      bind(request,`v${columns.length}`,col,value);
      columns.push(field);
    }
  }
  const object = quoteName(table.name);
  let statement;
  if (action === 'create') {
    const required = table.columns.filter(c => writableField(table,c,action) && !c.is_nullable && !c.has_default);
    if (required.some(c => !Object.hasOwn(values,c.name))) throw new Problem(400, 'Fill all required fields.');
    statement = columns.length ?
      `INSERT ${object} (${columns.map(ident).join(',')}) VALUES (${columns.map((_,i) => `@v${i}`).join(',')})` :
      `INSERT ${object} DEFAULT VALUES`;
  } else {
    if (Object.keys(key).length !== table.key.length) throw new Problem(400, 'Provide the complete primary key.');
    const where = table.key.map((field,i) => {
      if (!Object.hasOwn(key,field)) throw new Problem(400, 'Provide the complete primary key.');
      bind(request,`k${i}`,table.columns.find(c => c.name === field),key[field]);
      return `${ident(field)}=@k${i}`;
    }).join(' AND ');
    if (action === 'update' && !columns.length) throw new Problem(400, 'Provide at least one editable field.');
    statement = action === 'delete' ? `DELETE FROM ${object} WHERE ${where}` :
      `UPDATE ${object} SET ${columns.map((col,i) => `${ident(col)}=@v${i}`).join(',')} WHERE ${where}`;
  }
  // Each statement is atomic. Read @@ROWCOUNT after trigger execution.
  const { recordset: [result] } = await request.query(`${statement}; SELECT @@ROWCOUNT AS affected;`);
  if (result.affected !== 1) throw new Problem(404, 'The row no longer exists.');
  return { affected: result.affected };
}
