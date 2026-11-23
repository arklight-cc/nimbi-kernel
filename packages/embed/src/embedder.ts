import { join } from 'node:path';
import { EMBED_MODELS, type EmbedModelInfo } from './models.ts';

export type DeviceChoice = 'auto' | 'gpu' | 'cpu';

export class EmbedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbedError';
  }
}

/** How each OS uses the GPU (onnxruntime-node): DirectML on Windows, CUDA on Linux. */
function gpuDevice(): string | null {
  if (process.platform === 'win32') return 'dml';
  if (process.platform === 'linux') return 'cuda';
  return null;
}

/**
 * Turns text into vectors that represent meaning. Closer meaning gives a larger dot product (vectors have length 1).
 * Tries the GPU and falls back to the CPU (device=auto). `device` tells where it runs.
 */
export class Embedder {
  private constructor(
    readonly info: EmbedModelInfo,
    private readonly tokenizer: any,
    private readonly model: any,
    /** Where it actually runs ('dml' / 'cuda' / 'cpu'). */
    readonly device: string,
    readonly dtype: string,
    readonly loadMs: number,
    /** Why the GPU could not be used, when it was tried. */
    readonly fallbackReason: string | null,
  ) {}

  /**
   * @param opts.threads maximum cores on the CPU (default 2). Using all cores slows speech synthesis and recognition on the same PC
   */
  static async load(name: string, opts: { device?: DeviceChoice; cacheDir?: string; threads?: number } = {}): Promise<Embedder> {
    const info = EMBED_MODELS[name];
    if (!info) throw new EmbedError(`unknown embedding model: ${name} (available: ${Object.keys(EMBED_MODELS).join(', ')})`);
    let tf: typeof import('@huggingface/transformers');
    try {
      tf = await import('@huggingface/transformers');
    } catch (e) {
      throw new EmbedError(`cannot load the embedding library. Run corepack pnpm install (${String(e)})`);
    }
    tf.env.cacheDir = opts.cacheDir ?? join('data', 'models', 'embed');
    tf.env.allowLocalModels = false;
    const t0 = performance.now();
    const tokenizer = await tf.AutoTokenizer.from_pretrained(info.repo);
    const choice = opts.device ?? 'auto';
    const gpu = gpuDevice();
    let fallbackReason: string | null = null;
    if (choice !== 'cpu') {
      if (!gpu) {
        fallbackReason = 'no known way to use the GPU on this OS';
        if (choice === 'gpu') throw new EmbedError(fallbackReason);
      } else {
        try {
          const model = await tf.AutoModel.from_pretrained(info.repo, { device: gpu as never, dtype: info.dtype.gpu as never });
          const e = new Embedder(info, tokenizer, model, gpu, info.dtype.gpu, performance.now() - t0, null);
          await e.embed(['check'], 'query'); // run once to make sure it really works on the GPU
          return e;
        } catch (err) {
          fallbackReason = err instanceof Error ? err.message.split('\n')[0]! : String(err);
          if (choice === 'gpu') throw new EmbedError(`cannot run on the GPU: ${fallbackReason}`);
        }
      }
    }
    const threads = Math.max(1, Math.round(opts.threads ?? 2));
    const model = await tf.AutoModel.from_pretrained(info.repo, {
      device: 'cpu',
      dtype: info.dtype.cpu as never,
      session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 } as never,
    });
    return new Embedder(info, tokenizer, model, 'cpu', info.dtype.cpu, performance.now() - t0, fallbackReason);
  }

  /** Turns texts into vectors. kind picks the prefix (searching side or stored side). */
  async embed(texts: string[], kind: 'query' | 'doc'): Promise<Float32Array[]> {
    const prefix = kind === 'query' ? this.info.queryPrefix : this.info.docPrefix;
    const inputs = this.tokenizer(texts.map((t) => prefix + t), { padding: true, truncation: true, max_length: 512 });
    const out = await this.model(inputs);
    const hidden = out.last_hidden_state ?? out.token_embeddings;
    if (!hidden) throw new EmbedError('the model output has no last_hidden_state');
    const [batch, seq, dim] = hidden.dims as [number, number, number];
    const data = hidden.data as Float32Array | Uint16Array;
    const f = toFloat(data);
    const mask = (inputs.attention_mask.tolist() as (number | bigint)[][]).map((r) => r.map(Number));
    const vecs: Float32Array[] = [];
    for (let b = 0; b < batch; b++) {
      const v = new Float32Array(dim);
      const m = mask[b]!;
      if (this.info.pooling === 'cls') {
        v.set(f.subarray(b * seq * dim, b * seq * dim + dim));
      } else if (this.info.pooling === 'last') {
        const last = m.lastIndexOf(1);
        v.set(f.subarray((b * seq + last) * dim, (b * seq + last + 1) * dim));
      } else {
        let n = 0;
        for (let s = 0; s < seq; s++) {
          if (!m[s]) continue;
          n++;
          const off = (b * seq + s) * dim;
          for (let d = 0; d < dim; d++) v[d]! += f[off + d]!;
        }
        for (let d = 0; d < dim; d++) v[d]! /= Math.max(1, n);
      }
      vecs.push(normalize(v));
    }
    return vecs;
  }

  async dispose(): Promise<void> {
    await this.model?.dispose?.();
  }
}

/** Turns half-precision (fp16) output into ordinary floats too. */
function toFloat(data: Float32Array | Uint16Array): Float32Array {
  if (data instanceof Float32Array) return data;
  // Newer Node returns a Float16Array whose values are already numbers, so copy them as they are
  if (!(data instanceof Uint16Array)) return Float32Array.from(data as ArrayLike<number>);
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = halfToFloat(data[i]!);
  return out;
}

function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (m / 1024);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + m / 1024);
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}

/** Closeness of two length-1 vectors (cosine similarity). */
export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
