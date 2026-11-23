/**
 * The child process that runs embeddings.
 * One computation (30 to 80 ms) on the main thread stops the 20 ms audio send loop
 * (measured 2026-11-16: a 5 ms timer stalled up to 81 ms). So all computing happens here.
 * A process rather than a thread because speech recognition (sherpa-onnx) in the same process
 * brings a different onnxruntime version and they clash (2026-11-18: loading speech recognition first
 * broke embeddings; loading embeddings first changed speech recognition's partial results).
 */
import { EMBED_INIT_ENV } from './client.ts';
import { Embedder, type DeviceChoice } from './embedder.ts';

export type EmbedWorkerInit = { model: string; device: DeviceChoice; threads?: number; cacheDir?: string };
export type EmbedWorkerRequest = { id: number; texts: string[]; kind: 'query' | 'doc' };
export type EmbedWorkerReply =
  | { type: 'ready'; device: string; dtype: string; loadMs: number; fallbackReason: string | null }
  | { type: 'fatal'; error: string }
  | { type: 'result'; id: number; vecs: Float32Array[] }
  | { type: 'error'; id: number; error: string };

const send = (m: EmbedWorkerReply) => process.send?.(m);
// Exit when the parent is gone (never left behind)
process.on('disconnect', () => process.exit(0));

const init = JSON.parse(process.env[EMBED_INIT_ENV] ?? '{}') as EmbedWorkerInit;
try {
  const e = await Embedder.load(init.model, { device: init.device, threads: init.threads, cacheDir: init.cacheDir });
  // One request at a time, in order (running them together would ignore the core limit)
  let queue = Promise.resolve();
  process.on('message', (req: EmbedWorkerRequest) => {
    queue = queue.then(async () => {
      try {
        send({ type: 'result', id: req.id, vecs: await e.embed(req.texts, req.kind) });
      } catch (err) {
        send({ type: 'error', id: req.id, error: err instanceof Error ? err.message : String(err) });
      }
    });
  });
  send({ type: 'ready', device: e.device, dtype: e.dtype, loadMs: e.loadMs, fallbackReason: e.fallbackReason });
} catch (err) {
  send({ type: 'fatal', error: err instanceof Error ? err.message : String(err) });
}
