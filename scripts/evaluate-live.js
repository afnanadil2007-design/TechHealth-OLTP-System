import { setTimeout as wait } from 'node:timers/promises';
import { assistant } from '../app/ai/assistant.js';
import { connect } from '../app/database.js';
import { runQuery } from '../app/query.js';
import { cases, matches } from '../test/eval/generation-set.js';

// Sends real questions to the configured provider and runs the reviewed SQL as the read-only identity.
// Usage: npm run eval:live -- [case ids]. Each case costs one provider request, or two when a correction is needed.
const wanted = process.argv.slice(2);
const chosen = cases.filter(item => !wanted.length || wanted.includes(item.id));
const pool = await connect('read');
const ask = assistant();
const base = { role:'operator',pool,signal:new AbortController().signal,
  execute:async compile => runQuery(pool.request(),await compile()) };
const sessions = new Map();
let passed = 0;
let tokens = 0;
const times = [];
try {
  for (const item of chosen) {
    const earlier = item.after ? sessions.get(item.after) : undefined;
    if (item.after && !earlier) { console.log(`SKIP ${item.id}: run ${item.after} in the same command`); continue; }
    const state = earlier?.state ?? {};
    const post = (path,data) => ask('POST',path,{ ...base,state,data });
    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        const context = await post('context',{ question:item.question,follow:Boolean(earlier),sql:earlier?.sql });
        result = await post('generate',{ context:context.id });
        break;
      } catch (error) {
        if (error.status !== 429 || !error.retryAfter || error.retryAfter > 65 || attempt >= 3) throw error;
        await wait((error.retryAfter + 1) * 1000);
      }
    }
    let ok = item.outcome ? item.outcome.includes(result.outcome) : result.outcome === 'query';
    let rows;
    if (result.outcome === 'query') {
      sessions.set(item.id,{ state,sql:result.sql });
      ({ rows } = await post('run',{ text:result.sql,review:result.review.id }));
      if (ok) ok = matches(item,rows) && (!item.schema || result.review.objects.every(name => name.startsWith(`${item.schema}.`)));
    }
    passed += ok;
    tokens += result.tokens;
    if (result.attempts) times.push(result.durationMs);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${item.id} | ${result.outcome} | ${result.attempts} call(s), ${result.tokens} tokens, ${result.durationMs} ms`);
    if (!ok || process.env.TH_EVAL_VERBOSE) console.log(`  ${JSON.stringify({ sql:result.sql,explanation:result.explanation,assumptions:result.assumptions,
      clarification:result.clarification,message:result.message,rows })}`);
  }
} finally {
  await pool.close();
}
times.sort((a,b) => a - b);
console.log(`${passed}/${chosen.length} passed | ${tokens} tokens | generation median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms`);
if (passed !== chosen.length) process.exitCode = 1;
