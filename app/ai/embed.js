import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Problem } from '../catalog.js';

// Local sentence embeddings. Files are pinned by commit and SHA-256, downloaded only by `npm run ai -- model`,
// and read from disk afterwards. Questions and schema text are embedded in this process and never leave it.
export const model = {
  id:'Xenova/all-MiniLM-L6-v2', revision:'751bff37182d3f1213fa05d7196b954e230abad9', dimensions:384, license:'Apache-2.0',
  files:{ 'tokenizer.json':['tokenizer.json','da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0'],
    'tokenizer_config.json':['tokenizer_config.json','9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3'],
    'model.onnx':['onnx/model_quantized.onnx','afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1'] },
};
const maxTokens = 256;

export const aiDirectory = () => process.env.TH_AI_DIR ?? fileURLToPath(new URL('../../.local/ai/',import.meta.url));
const modelDirectory = () => join(aiDirectory(),'model');
const digest = data => createHash('sha256').update(data).digest('hex');

export class Unavailable extends Problem {
  constructor(message,options) {
    super(503,message);
    if (options) this.cause = options.cause;
  }
}

export async function downloadModel(log = () => {}) {
  await mkdir(modelDirectory(),{ recursive:true });
  for (const [name,[remote,expected]] of Object.entries(model.files)) {
    const path = join(modelDirectory(),name);
    const existing = await readFile(path).catch(() => null);
    if (existing && digest(existing) === expected) {
      log(`${name} verified`);
      continue;
    }
    const response = await fetch(`https://huggingface.co/${model.id}/resolve/${model.revision}/${remote}`,{ signal:AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`Model download failed with HTTP ${response.status}.`);
    const data = Buffer.from(await response.arrayBuffer());
    if (digest(data) !== expected) throw new Error(`${name} did not match its pinned SHA-256.`);
    await writeFile(`${path}.part`,data);
    await rename(`${path}.part`,path);
    log(`${name} downloaded and verified (${(data.length / 1e6).toFixed(1)} MB)`);
  }
}

export function localEmbedder() {
  let loading;
  async function load() {
    const [vocabulary,config,weights] = await Promise.all(Object.entries(model.files).map(async ([name,[,expected]]) => {
      const data = await readFile(join(modelDirectory(),name)).catch(() => null);
      if (!data) throw new Unavailable('The embedding model is not installed. Run npm run ai -- model.');
      if (digest(data) !== expected) throw new Unavailable('The embedding model failed its checksum. Run npm run ai -- model.');
      return data;
    }));
    const [{ Tokenizer },{ default:runtime }] = await Promise.all([import('@huggingface/tokenizers'),import('onnxruntime-node')]);
    return { runtime,tokenizer:new Tokenizer(JSON.parse(vocabulary),JSON.parse(config)),
      session:await runtime.InferenceSession.create(weights,{ intraOpNumThreads:2,logSeverityLevel:3 }) };
  }
  return {
    name:`${model.id}@${model.revision.slice(0,12)}`, dimensions:model.dimensions,
    async embed(texts) {
      loading ??= load().catch(error => { loading = undefined; throw error; });
      const { runtime,tokenizer,session } = await loading;
      const vectors = [];
      for (const text of texts) {
        const { ids:all } = tokenizer.encode(text);
        const ids = all.length > maxTokens ? [...all.slice(0,maxTokens - 1),all.at(-1)] : all;
        const tensor = values => new runtime.Tensor('int64',BigInt64Array.from(values,BigInt),[1,ids.length]);
        const { last_hidden_state:hidden } = await session.run({ input_ids:tensor(ids),
          attention_mask:tensor(ids.map(() => 1)),token_type_ids:tensor(ids.map(() => 0)) });
        const vector = new Float32Array(model.dimensions);
        for (let i = 0; i < hidden.data.length; i++) vector[i % model.dimensions] += hidden.data[i];
        const length = Math.hypot(...vector);
        vectors.push(vector.map(value => value / length));
      }
      return vectors;
    },
  };
}
