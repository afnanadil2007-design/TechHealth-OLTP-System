import { localEmbedder } from '../app/ai/embed.js';
import { openIndex } from '../app/ai/index.js';
import { retrieve } from '../app/ai/retrieve.js';
import { coverage, related, unrelated } from '../test/eval/retrieval-set.js';
import { metadata } from '../test/schema-fixture.js';

// Compares the two searches with their fusion on the same five-object budget, then the context actually supplied.
const index = await openIndex();
const embedder = localEmbedder();
await embedder.embed(['warm up']);
const totals = { semantic:0,keyword:0,hybrid:0,supplied:0 };
const times = [];
let tables = 0;
let lowest = 1;
for (const [question,needs] of related) {
  const started = performance.now();
  const result = await retrieve({ question,metadata,index,embedder });
  times.push(performance.now() - started);
  const names = { ...result.ranking,supplied:result.objects.map(item => item.name) };
  tables += names.supplied.length;
  lowest = Math.min(lowest,result.best);
  for (const key of Object.keys(totals)) totals[key] += coverage(needs,key === 'supplied' ? names[key] : names[key].slice(0,5));
  if (coverage(needs,names.supplied) < 1) console.log(`Missed: ${question} -> ${names.supplied.join(', ')}`);
}
console.log(`${related.length} questions. Share of needed tables found:`);
for (const [key,value] of Object.entries(totals)) console.log(`  ${key.padEnd(9)}${(100 * value / related.length).toFixed(1)}%`);
times.sort((a,b) => a - b);
console.log(`Context ${(tables / related.length).toFixed(1)} objects; median ${times[times.length >> 1].toFixed(1)} ms, slowest ${times.at(-1).toFixed(1)} ms`);
let highest = 0;
for (const question of unrelated) {
  const result = await retrieve({ question,metadata,index,embedder });
  highest = Math.max(highest,result.best);
  console.log(`${result.sufficient ? 'ACCEPTED' : 'Declined'}: ${question}`);
}
console.log(`Lowest related similarity ${lowest.toFixed(3)}; highest unrelated ${highest.toFixed(3)}`);
index.close();
