import { createHash, randomBytes } from 'node:crypto';
import { catalog, Problem } from '../catalog.js';
import { describeQuery } from '../query.js';
import { compileSelect } from '../select.js';
import { localEmbedder } from './embed.js';
import { chatProvider, generate } from './generate.js';
import { buildIndex, fingerprints, openIndex, visible } from './index.js';
import { retrieve } from './retrieve.js';

const reviewLife = 10 * 60 * 1000;
const id = () => randomBytes(18).toString('base64url');
const digest = compiled => createHash('sha256').update(JSON.stringify([compiled.statement,compiled.parameters])).digest('hex');

function asked(value) {
  const question = typeof value === 'string' ? value.trim() : '';
  if (question.length < 3 || question.length > 500 || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(question)) {
    throw new Problem(400,'Ask a question of 3 to 500 characters.');
  }
  return question;
}

// Operator-only workflow. `state` lives on the signed-in session, so sign-out or expiry discards it.
export function assistant({ provider = chatProvider(),embedder = localEmbedder(),now = Date.now } = {}) {
  let generating = false;
  let building = false;

  async function current(metadata) {
    const index = await openIndex();
    const reasons = index.stale(fingerprints(metadata,embedder));
    if (!reasons.length) return index;
    index.close();
    throw new Problem(409,`The schema index is out of date. ${reasons.join(' ')} Rebuild it before asking.`);
  }

  // Every Ask AI step compiles against the same catalog view, without the withheld contact columns.
  const compile = async (pool,text) => compileSelect(text,visible(await catalog(pool)));

  // Parses, resolves and rewrites the SQL, then has SQL Server compile it without running it.
  async function inspect(pool,text) {
    const compiled = await compile(pool,text);
    const columns = await describeQuery(pool,compiled);
    return { compiled,columns };
  }

  function approve(state,text,{compiled,columns}) {
    state.review = { id:id(),text,digest:digest(compiled),expires:now() + reviewLife };
    return { id:state.review.id,statement:compiled.statement,parameters:compiled.parameters,objects:compiled.objects,
      joins:compiled.joins,notes:compiled.notes,columns };
  }

  const routes = {
    async 'GET status'({ pool }) {
      const { model,host,configured } = provider.settings;
      const result = { provider:{ model,host,configured },embedding:embedder.name,index:{ state:'missing' } };
      try {
        const index = await openIndex();
        try {
          const reasons = index.stale(fingerprints(await catalog(pool),embedder));
          result.index = { state:reasons.length ? 'stale' : 'ready',reasons,entries:Number(index.meta.entries),built:index.meta.built_utc };
        } finally {
          index.close();
        }
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        result.index.reasons = [error.message];
      }
      return result;
    },

    async 'POST index'({ pool }) {
      if (building) throw new Problem(409,'The schema index is already being built.');
      building = true;
      try {
        const meta = await buildIndex(await catalog(pool),embedder);
        return { entries:Number(meta.entries),built:meta.built_utc };
      } finally {
        building = false;
      }
    },

    // Step 1: embed the question locally and retrieve schema context.
    async 'POST context'({ pool,state,data }) {
      const question = asked(data.question);
      const follow = data.follow === true;
      const metadata = await catalog(pool);
      const turns = follow ? (state.turns ?? []).slice(-4) : [];
      const sql = follow && typeof data.sql === 'string' && data.sql.trim() ? data.sql.trim() : undefined;
      const pinned = sql ? compileSelect(sql,visible(metadata)).objects : [];
      state.review = undefined;
      const started = performance.now();
      const index = await current(metadata);
      let context;
      try {
        context = await retrieve({ question:[...turns.map(turn => turn.question),question].join('. '),pinned,metadata,index,embedder });
      } finally {
        index.close();
      }
      state.context = { id:id(),question,turns,sql,context };
      return { id:state.context.id,sufficient:context.sufficient,durationMs:Math.round(performance.now() - started),embedding:embedder.name,
        objects:context.objects.map(item => ({ ...item,columns:item.columns.map(col => col.name) })),
        relationships:context.relationships.map(edge => ({ name:edge.name ?? 'Shared business key',child:edge.child,parent:edge.parent,pairs:edge.pairs })),
        definitions:context.definitions,examples:context.examples };
    },

    // Step 2: ask the model, using only the context this session retrieved.
    async 'POST generate'({ pool,state,data,signal }) {
      const held = state.context;
      if (!held || data.context !== held.id) throw new Problem(409,'Retrieve schema context for this question first.');
      if (generating) throw new Problem(429,'A query is already being generated. Try again after it completes.');
      state.context = undefined;
      const { question,turns,sql,context } = held;
      if (!context.sufficient) {
        return { outcome:'unsupported',explanation:'Nothing in the TechHealth schema is close to this question, so no model was called. Name a topic such as customers, sales, products, devices, coaching, health metrics or support tickets.',
          assumptions:[],attempts:0,tokens:0,durationMs:0 };
      }
      generating = true;
      const started = performance.now();
      try {
        let checked;
        const result = await generate({ provider,signal,question,turns,sql,context,today:new Date(now()).toISOString().slice(0,10),
          validate:async draft => { checked = await inspect(pool,draft); } });
        if (signal.aborted) throw new Problem(499,'Request cancelled.');
        result.durationMs = Math.round(performance.now() - started);
        if (['query','clarify'].includes(result.outcome)) {
          state.turns = [...turns,{ question,clarification:result.clarification }];
        }
        if (result.outcome === 'query') result.review = approve(state,result.sql,checked);
        return result;
      } finally {
        generating = false;
      }
    },

    // Step 3: validate exact text. Each validation replaces the session's earlier review.
    async 'POST review'({ pool,state,data }) {
      state.review = undefined;
      return approve(state,data.text,await inspect(pool,data.text));
    },

    // Step 4: run text that this session reviewed. The review is used once and everything is validated again.
    async 'POST run'({ state,data,pool,execute }) {
      const { review } = state;
      state.review = undefined;
      if (!review || typeof data.review !== 'string' || data.review !== review.id || data.text !== review.text || now() >= review.expires) {
        throw new Problem(409,'This exact SQL has no current review. Check it again before running.');
      }
      return execute(async () => {
        const compiled = await compile(pool,data.text);
        if (digest(compiled) !== review.digest) throw new Problem(409,'The schema changed after the review. Check the SQL again.');
        return compiled;
      });
    },
  };

  return function handle(method,path,request) {
    if (request.role !== 'operator') throw new Problem(403,'Only the operator can use Ask AI.');
    const route = `${method} ${path}`;
    if (!Object.hasOwn(routes,route)) throw new Problem(404,'Unknown Studio route.');
    return routes[route](request);
  };
}
