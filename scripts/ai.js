import { connect } from '../app/database.js';
import { catalog } from '../app/catalog.js';
import { downloadModel, localEmbedder } from '../app/ai/embed.js';
import { chatProvider } from '../app/ai/generate.js';
import { buildIndex, fingerprints, openIndex } from '../app/ai/index.js';
import { retrieve } from '../app/ai/retrieve.js';

const [command,...rest] = process.argv.slice(2);

async function schema() {
  const pool = await connect('read');
  try { return await catalog(pool); } finally { await pool.close(); }
}

async function run() {
  const embedder = localEmbedder();
  if (command === 'model') return downloadModel(line => console.log(line));
  if (command === 'index') {
    const metadata = await schema();
    const started = performance.now();
    const meta = await buildIndex(metadata,embedder);
    console.log(`Indexed ${meta.entries} schema entries in ${Math.round(performance.now() - started)} ms`);
    console.log(`${meta.embedding_model} | index v${meta.index_version} | schema ${meta.schema_fingerprint.slice(0,12)}`);
    return;
  }
  if (command === 'status') {
    const metadata = await schema();
    const index = await openIndex();
    const stale = index.stale(fingerprints(metadata,embedder));
    index.close();
    console.log(stale.length ? `Schema index is stale. ${stale.join(' ')} Run npm run ai -- index.` :
      `Schema index is current: ${index.meta.entries} entries, built ${index.meta.built_utc}.`);
    if (stale.length) process.exitCode = 1;
    return;
  }
  if (command === 'check') {
    const provider = chatProvider();
    const available = await provider.check();
    console.log(`${provider.settings.host} accepted the key. ${provider.settings.model} is ${available ? 'available' : 'NOT listed for this key'}.`);
    if (!available) process.exitCode = 1;
    return;
  }
  if (command === 'search' && rest.length) {
    const index = await openIndex();
    const result = await retrieve({ question:rest.join(' '),metadata:await schema(),index,embedder });
    index.close();
    console.log(result.sufficient ? 'Relevant schema found' : 'Nothing in the index is close to this question');
    for (const item of result.objects) console.log(`  ${item.name.padEnd(32)} ${item.similarity?.toFixed(3) ?? '     '}  ${item.reasons.join(', ')}`);
    console.log(`  Definitions: ${result.definitions.map(item => item.name).join(', ') || 'none'}`);
    console.log(`  Examples: ${result.examples.map(item => item.question).join(' | ') || 'none'}`);
    return;
  }
  throw new Error('Use ai -- model, index, status, check or search "question".');
}

run().catch(error => {
  console.error(error.code && !error.message ? error.code : error.message);
  process.exitCode = 1;
});
