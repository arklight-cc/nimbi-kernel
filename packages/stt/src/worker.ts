/**
 * The worker thread that runs speech recognition.
 * Transcription (30 to 300 ms per call) on the main thread would stop the 20 ms audio send loop
 * and break up the voice. So all computing happens here and the main thread talks to it by messages.
 */
import { parentPort, workerData } from 'node:worker_threads';
import type { SttProviderConfig } from './config.ts';
import { SherpaProvider } from './sherpa.ts';

type Init = { fast: { name: string; cfg: SttProviderConfig }; accurate: { name: string; cfg: SttProviderConfig } };
export type WorkerRequest = { id: number; which: 'fast' | 'accurate'; samples: Float32Array };
export type WorkerReply =
  | { type: 'ready'; loadMs: number }
  | { type: 'fatal'; error: string }
  | { type: 'result'; id: number; text: string; ms: number; emotion?: string; event?: string }
  | { type: 'error'; id: number; error: string };

const port = parentPort!;
const init = workerData as Init;

try {
  const t0 = performance.now();
  const fast = new SherpaProvider(init.fast.name, init.fast.cfg);
  // When both stages use the same model, load it once
  const accurate = init.accurate.cfg.model === init.fast.cfg.model ? fast : new SherpaProvider(init.accurate.name, init.accurate.cfg);
  fast.load();
  accurate.load();
  // The first run is slow, so warm up with silence
  const warm = new Float32Array(16000);
  fast.transcribeSamples(warm, 16000);
  accurate.transcribeSamples(warm, 16000);
  port.postMessage({ type: 'ready', loadMs: performance.now() - t0 } satisfies WorkerReply);

  port.on('message', (req: WorkerRequest) => {
    try {
      const t1 = performance.now();
      const r = (req.which === 'fast' ? fast : accurate).recognizeSamples(req.samples, 16000);
      port.postMessage({ type: 'result', id: req.id, text: r.text, emotion: r.emotion, event: r.event, ms: performance.now() - t1 } satisfies WorkerReply);
    } catch (e) {
      port.postMessage({ type: 'error', id: req.id, error: e instanceof Error ? e.message : String(e) } satisfies WorkerReply);
    }
  });
} catch (e) {
  port.postMessage({ type: 'fatal', error: e instanceof Error ? e.message : String(e) } satisfies WorkerReply);
}
