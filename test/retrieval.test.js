import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { localEmbedder } from '../app/ai/embed.js';
import { buildIndex, openIndex } from '../app/ai/index.js';
import { retrieve } from '../app/ai/retrieve.js';
import { coverage, heldOut, related, unrelated } from './eval/retrieval-set.js';
import { metadata } from './schema-fixture.js';

// Runs the real local embedding model. Install it first with `npm run ai -- model`.
let folder, index;
const embedder = localEmbedder();
before(async () => {
  folder = await mkdtemp(join(tmpdir(),'techhealth-retrieval-'));
  await buildIndex(metadata,embedder,join(folder,'index.sqlite'));
  index = await openIndex(join(folder,'index.sqlite'));
});
after(async () => {
  index?.close();
  await rm(folder,{ recursive:true,force:true });
});
const ask = question => retrieve({ question,metadata,index,embedder });

test('fused retrieval supplies the needed tables and beats keyword search alone',async () => {
  const score = { keyword:0,hybrid:0,supplied:0 };
  for (const [question,needs] of related) {
    const result = await ask(question);
    assert.ok(result.sufficient,question);
    assert.ok(result.objects.length <= 8);
    score.keyword += coverage(needs,result.ranking.keyword.slice(0,5)) / related.length;
    score.hybrid += coverage(needs,result.ranking.hybrid.slice(0,5)) / related.length;
    score.supplied += coverage(needs,result.objects.map(item => item.name)) / related.length;
  }
  assert.ok(score.supplied >= 0.95,JSON.stringify(score));
  assert.ok(score.hybrid > score.keyword + 0.1,JSON.stringify(score));
});

test('held-out questions keep most of their needed tables',async () => {
  let score = 0;
  for (const [question,needs] of heldOut) score += coverage(needs,(await ask(question)).objects.map(item => item.name)) / heldOut.length;
  assert.ok(score >= 0.8,String(score));
});

test('paraphrases reach the same sales and customer context',async () => {
  for (const question of ['Which customers generated the highest net sales?','Rank buyers by the money they brought in','Who are our biggest spenders?']) {
    const result = await ask(question);
    const names = result.objects.map(item => item.name);
    assert.ok(names.some(name => ['dw.FactSales','oltp.Sales'].includes(name)),`${question}: ${names}`);
    assert.ok(names.some(name => ['dw.DimCustomer','oltp.Customers'].includes(name)),`${question}: ${names}`);
    assert.ok(result.relationships.length,question);
  }
});

test('questions outside the schema are declined before any model call',async () => {
  for (const question of unrelated) assert.equal((await ask(question)).sufficient,false,question);
});
