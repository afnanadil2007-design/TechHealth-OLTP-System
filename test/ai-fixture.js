import { createHash } from 'node:crypto';
import { chatProvider } from '../app/ai/generate.js';

// Deterministic stand-ins for automated tests. They exercise the workflow, not model or retrieval quality.
export function hashEmbedder(name = 'test-hash-embedder@1') {
  return { name,dimensions:2048,async embed(texts) {
    return texts.map(text => {
      const vector = new Float32Array(2048);
      for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
        vector[createHash('sha256').update(word.replace(/s$/,'')).digest().readUInt16BE(0) % 2048] += 1;
      }
      const length = Math.hypot(...vector) || 1;
      return vector.map(value => value / length);
    });
  } };
}

export const draft = (values = {}) => ({ outcome:'query',sql:'',explanation:'Mocked explanation.',objects:[],assumptions:[],clarification:'',...values });
export const reply = (content,extra = {}) => new Response(JSON.stringify({ model:'mock-model',usage:{ total_tokens:10 },
  choices:[{ finish_reason:'stop',message:{ content:typeof content === 'string' ? content : JSON.stringify(content) } }],...extra }),{ status:200 });

// A provider with the real HTTP client over a scripted transport shaped like the chat completions API.
export function mockProvider(answer) {
  const sent = [];
  const provider = chatProvider({ env:{ TH_LLM_KEY:'test-only-key',TH_LLM_BASE_URL:'https://mock.invalid/v1',TH_LLM_MODEL:'mock-model' },
    fetch:async (url,options) => {
      const request = { url,...options,body:options.body && JSON.parse(options.body) };
      sent.push(request);
      return answer(request,sent.length);
    } });
  return { provider,sent };
}
