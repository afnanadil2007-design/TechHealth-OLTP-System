import { createHash } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { businessLinks } from '../catalog.js';
import { compileSelect } from '../select.js';
import { aiDirectory, Unavailable } from './embed.js';
import { definitions, objects, vetted, withheld } from './knowledge.js';

export const indexVersion = 1; // Raise when the entry layout or the store tables change.
export const indexPath = () => join(aiDirectory(),'schema-index.sqlite');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function columnType({type,max_length:length,precision,scale}) {
  if (['varchar','char'].includes(type)) return `${type}(${length})`;
  return type === 'decimal' ? `decimal(${precision},${scale})` : type;
}

// The catalog as the assistant may see it: allowlisted objects without withheld contact columns.
export const visible = metadata => ({ ...metadata,tables:metadata.tables.map(table =>
  ({ ...table,columns:table.columns.filter(col => !withheld.has(`${table.name}.${col.name}`)) })) });

const spoken = name => name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[._]/g,' ').toLowerCase();

export function entries(metadata) {
  const known = new Map(metadata.tables.map(table => [table.name,table]));
  const missing = [...Object.keys(objects),...definitions.flatMap(item => item.objects),
    ...businessLinks.flatMap(edge => [edge.child,edge.parent])].filter(name => !known.has(name));
  const undescribed = [...known.keys()].filter(name => !objects[name]);
  const columns = businessLinks.flatMap(edge => edge.pairs.flatMap(pair => [[edge.child,pair.child],[edge.parent,pair.parent]]))
    .filter(([name,column]) => !known.get(name)?.columns.some(col => col.name === column)).map(parts => parts.join('.'));
  if (missing.length || undescribed.length || columns.length) {
    throw new Error(`Curated schema knowledge does not match SQL Server: ${[...missing,...undescribed,...columns].join(', ')}.`);
  }
  const scope = visible(metadata);
  return [
    ...scope.tables.map(table => ({ kind:'object',name:table.name,objects:[table.name],
      meaning:`${spoken(table.name.split('.')[1])}. ${objects[table.name]}`,
      keywords:`${table.name} ${spoken(table.name)} ${table.columns.map(col => `${col.name} ${spoken(col.name)}`).join(' ')} ${objects[table.name]}` })),
    ...[...metadata.relationships,...businessLinks].map(edge => {
      const on = edge.pairs.map(pair => `${edge.child}.${pair.child} = ${edge.parent}.${pair.parent}`).join(' AND ');
      return { kind:'relationship',name:edge.name ?? 'Shared business key',objects:[edge.child,edge.parent],
        meaning:`${spoken(edge.child.split('.')[1])} belongs to ${spoken(edge.parent.split('.')[1])} by ${edge.pairs.map(pair => spoken(pair.child)).join(' and ')}`,
        keywords:`${edge.name ?? ''} ${on}` };
    }),
    ...definitions.map(item => ({ kind:'definition',name:item.name,objects:item.objects,
      meaning:`${item.name}. ${item.text}`,keywords:`${item.name} ${item.text}`,body:item.text })),
    ...vetted.map(item => ({ kind:'example',name:item.question,objects:compileSelect(item.sql,scope).objects,
      meaning:item.question,keywords:item.question,body:item.sql })),
  ];
}

export function fingerprints(metadata,embedder) {
  const schema = hash([metadata.tables.map(table => [table.name,table.kind,table.key,
    table.columns.map(col => [col.name,columnType(col),col.is_nullable])]),
  metadata.relationships.map(edge => [edge.name,edge.child,edge.parent,edge.pairs,edge.trusted])]);
  return { index_version:String(indexVersion),embedding_model:embedder.name,schema_fingerprint:schema,
    knowledge_fingerprint:hash([objects,definitions,vetted,[...withheld],businessLinks]) };
}

async function database(path,options) {
  const [{ DatabaseSync },vectors] = await Promise.all([import('node:sqlite'),import('sqlite-vec')]);
  const db = new DatabaseSync(path,{ allowExtension:true,...options });
  vectors.load(db);
  db.enableLoadExtension(false);
  return db;
}

// Builds beside the live file and swaps it in, so a failed build leaves the previous index usable.
export async function buildIndex(metadata,embedder,path = indexPath()) {
  const rows = entries(metadata);
  const vectors = await embedder.embed(rows.map(row => row.meaning));
  await mkdir(dirname(path),{ recursive:true });
  const draft = `${path}.${process.pid}.building`;
  await rm(draft,{ force:true });
  const db = await database(draft);
  try {
    db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE entry (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, objects TEXT NOT NULL,
        meaning TEXT NOT NULL, body TEXT) STRICT;
      CREATE VIRTUAL TABLE entry_vector USING vec0(id INTEGER PRIMARY KEY, kind TEXT PARTITION KEY,
        embedding FLOAT[${embedder.dimensions}] DISTANCE_METRIC=cosine);
      CREATE VIRTUAL TABLE entry_text USING fts5(kind UNINDEXED, keywords, tokenize='porter unicode61');
      BEGIN;`);
    const add = db.prepare('INSERT INTO entry VALUES (?,?,?,?,?,?)');
    const addVector = db.prepare('INSERT INTO entry_vector (id,kind,embedding) VALUES (?,?,?)');
    const addText = db.prepare('INSERT INTO entry_text (rowid,kind,keywords) VALUES (?,?,?)');
    rows.forEach((row,index) => {
      const id = BigInt(index + 1);
      add.run(id,row.kind,row.name,JSON.stringify(row.objects),row.meaning,row.body ?? null);
      addVector.run(id,row.kind,new Uint8Array(vectors[index].buffer));
      addText.run(id,row.kind,row.keywords);
    });
    const meta = { ...fingerprints(metadata,embedder),entries:String(rows.length),built_utc:new Date().toISOString() };
    for (const [key,value] of Object.entries(meta)) db.prepare('INSERT INTO meta VALUES (?,?)').run(key,value);
    db.exec('COMMIT');
    db.close();
    await rename(draft,path);
    return meta;
  } catch (error) {
    if (db.isOpen) db.close();
    await rm(draft,{ force:true });
    throw error;
  }
}

const reasons = { index_version:'The index format changed.',embedding_model:'The embedding model changed.',
  schema_fingerprint:'The SQL Server schema changed.',knowledge_fingerprint:'The curated schema notes changed.' };

export async function openIndex(path = indexPath()) {
  if (!await stat(path).catch(() => null)) throw new Unavailable('The schema index has not been built.');
  let db;
  try {
    db = await database(path,{ readOnly:true });
    const meta = Object.fromEntries(db.prepare('SELECT key,value FROM meta').all().map(row => [row.key,row.value]));
    const nearest = db.prepare(`SELECT e.*,1 - v.distance AS similarity FROM entry_vector AS v JOIN entry AS e ON e.id=v.id
      WHERE v.embedding MATCH ? AND v.k=? AND v.kind=? ORDER BY v.distance`);
    const matching = db.prepare(`SELECT e.* FROM entry_text JOIN entry AS e ON e.id=entry_text.rowid
      WHERE entry_text MATCH ? AND entry_text.kind=? ORDER BY bm25(entry_text) LIMIT ?`);
    const read = row => ({ ...row,objects:JSON.parse(row.objects) });
    return {
      meta,
      stale(expected) {
        return Object.keys(reasons).filter(key => meta[key] !== expected[key]).map(key => reasons[key]);
      },
      nearest:(vector,kind,count) => nearest.all(new Uint8Array(vector.buffer),BigInt(count),kind).map(read),
      matching(text,kind,count) {
        const words = [...new Set(text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [])].slice(0,60);
        return words.length ? matching.all(words.map(word => `"${word}"`).join(' OR '),kind,count).map(read) : [];
      },
      close:() => db.close(),
    };
  } catch (error) {
    if (db?.isOpen) db.close();
    throw new Unavailable('The schema index could not be read. Rebuild it.',{ cause:error });
  }
}
