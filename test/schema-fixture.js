import { readFileSync } from 'node:fs';

// Captured from SQL Server through catalog(). The integration suite checks it against the live schema.
export const metadata = JSON.parse(readFileSync(new URL('fixtures/catalog.json',import.meta.url),'utf8'));

export const schemaShape = ({tables,relationships}) => ({
  tables:tables.map(({name,kind,key,capability,columns}) => ({name,kind,key,capability,
    columns:columns.map(({name,type,max_length,precision,scale,is_nullable,is_computed,pk_order}) =>
      ({name,type,max_length,precision,scale,is_nullable,is_computed,pk_order}))})),
  relationships,
});
