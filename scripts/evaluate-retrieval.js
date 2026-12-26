import { localEmbedder } from '../app/ai/embed.js';
import { openIndex } from '../app/ai/index.js';
import { retrieve } from '../app/ai/retrieve.js';
import { coverage, heldOut, heldOutUnrelated, related, unrelated } from '../test/eval/retrieval-set.js';
import { metadata } from '../test/schema-fixture.js';

// Compares the two searches with their fusion on the same five-object budget, then the context actually supplied.
const index = await openIndex();
const embedder = localEmbedder();
await embedder.embed(['warm up']);

async function measure(title,questions,others) {
  const totals = { semantic:0,keyword:0,hybrid:0,supplied:0 };
  const times = [];
  let tables = 0;
  let declined = 0;
  console.log(`${title}: ${questions.length} questions. Share of needed tables found:`);
  for (const [question,needs] of questions) {
    const started = performance.now();
    const result = await retrieve({ question,metadata,index,embedder });
    times.push(performance.now() - started);
    const names = { ...result.ranking,supplied:result.objects.map(item => item.name) };
    tables += names.supplied.length;
    declined += !result.sufficient;
    for (const key of Object.keys(totals)) totals[key] += coverage(needs,key === 'supplied' ? names[key] : names[key].slice(0,5));
    if (!result.sufficient || coverage(needs,names.supplied) < 1) {
      console.log(`  ${result.sufficient ? 'Missed' : 'Declined'}: ${question} -> ${names.supplied.join(', ')}`);
    }
  }
  for (const [key,value] of Object.entries(totals)) console.log(`  ${key.padEnd(9)}${(100 * value / questions.length).toFixed(1)}%`);
  times.sort((a,b) => a - b);
  console.log(`  Context ${(tables / questions.length).toFixed(1)} objects; median ${times[times.length >> 1].toFixed(1)} ms, slowest ${times.at(-1).toFixed(1)} ms`);
  let refused = 0;
  for (const question of others) {
    const result = await retrieve({ question,metadata,index,embedder });
    refused += !result.sufficient;
    if (result.sufficient) console.log(`  Accepted although unrelated: ${question} (${result.best.toFixed(3)})`);
  }
  console.log(`  Unrelated questions declined: ${refused} of ${others.length}. Related questions declined: ${declined}`);
}

try {
  await measure('Development set',related,unrelated);
  await measure('Held-out set',heldOut,heldOutUnrelated);
} finally {
  index.close();
}
