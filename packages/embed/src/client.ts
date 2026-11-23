import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EmbedError, type DeviceChoice } from './embedder.ts';
import { EMBED_MODELS, type EmbedModelInfo } from './models.ts';
import type { EmbedWorkerInit, EmbedWorkerReply, EmbedWorkerRequest } from './worker.ts';

/** The common shape of a text embedder (child process or same thread). */
export interface TextEmbedder {
  readonly info: EmbedModelInfo;
  /** Where it actually runs ('dml' / 'cuda' / 'cpu'). */
  readonly device: string;
  readonly dtype: string;
  readonly loadMs: number;
  readonly fallbackReason: string | null;
  embed(texts: string[], kind: 'query' | 'doc'): Promise<Float32Array[]>;
  dispose(): Promise<void>;
}

/** Environment variable that carries the worker's settings. */
export const EMBED_INIT_ENV = 'NIMBI_EMBED_INIT';

/**
 * Runs embeddings in a child process (used like Embedder).
 * The main thread never stops while it computes, so call audio does not break up.
 * A process rather than a thread because speech recognition and onnxruntime clash (see worker.ts).
 */
export class EmbedWorker implements TextEmbedder {
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: Float32Array[]) => void; reject: (e: Error) => void }>();
  private closed = false;

  private constructor(
    private readonly child: ChildProcess,
    readonly info: EmbedModelInfo,
    readonly device: string,
    readonly dtype: string,
    readonly loadMs: number,
    readonly fallbackReason: string | null,
  ) {
    child.on('message', (m: EmbedWorkerReply) => {
      if (m.type !== 'result' && m.type !== 'error') return;
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.type === 'result') w.resolve(m.vecs);
      else w.reject(new EmbedError(m.error));
    });
    child.on('error', (e) => this.failAll(e));
    child.on('exit', () => this.failAll(new EmbedError('the embedding process exited')));
  }

  static start(model: string, opts: { device?: DeviceChoice; threads?: number; cacheDir?: string } = {}): Promise<EmbedWorker> {
    const info = EMBED_MODELS[model];
    if (!info) return Promise.reject(new EmbedError(`unknown embedding model: ${model} (available: ${Object.keys(EMBED_MODELS).join(', ')})`));
    const init: EmbedWorkerInit = { model, device: opts.device ?? 'auto', threads: opts.threads, cacheDir: opts.cacheDir };
    // advanced: pass Float32Array as is
    const child = fork(fileURLToPath(new URL('./worker.ts', import.meta.url)), [], {
      execArgv: ['--import', 'tsx'],
      env: { ...process.env, [EMBED_INIT_ENV]: JSON.stringify(init) },
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    return new Promise((resolve, reject) => {
      const fail = (e: unknown) => {
        child.kill();
        reject(e instanceof Error ? e : new EmbedError(String(e)));
      };
      const exited = (code: number | null) => fail(new EmbedError(`the embedding process exited before starting (${code})`));
      child.once('error', fail);
      child.once('exit', exited);
      child.once('message', (m: EmbedWorkerReply) => {
        child.off('error', fail);
        child.off('exit', exited);
        if (m.type === 'ready') resolve(new EmbedWorker(child, info, m.device, m.dtype, m.loadMs, m.fallbackReason));
        else fail(new EmbedError(m.type === 'fatal' ? m.error : 'could not start embeddings'));
      });
    });
  }

  embed(texts: string[], kind: 'query' | 'doc'): Promise<Float32Array[]> {
    if (this.closed) return Promise.reject(new EmbedError('the embedder is already closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.send({ id, texts, kind } satisfies EmbedWorkerRequest);
    });
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.child.exitCode !== null) return;
    const done = new Promise((r) => this.child.once('exit', r));
    this.child.kill();
    await done;
  }

  private failAll(e: Error): void {
    for (const w of this.waiting.values()) w.reject(e);
    this.waiting.clear();
  }
}
