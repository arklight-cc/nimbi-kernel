import { Worker } from 'node:worker_threads';
import type { SttConfig } from './config.ts';
import { MODELS } from './models.ts';
import { SttError } from './types.ts';
import type { WorkerReply, WorkerRequest } from './worker.ts';

/** emotion and event describe how the voice sounded (only SenseVoice gives them, 2026-11-19). */
export type SttOutcome = { text: string; ms: number; emotion?: string; event?: string };

/**
 * Speech recognition for conversation. Runs the fast stage (while speaking) and the accurate stage
 * (after speaking) in a worker thread, so the main thread never stops while the models compute.
 */
export class SttEngine {
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (o: SttOutcome) => void; reject: (e: Error) => void }>();
  private fastBusy = false;

  private constructor(
    private readonly worker: Worker,
    /** Time it took to load the models. */
    readonly loadMs: number,
  ) {
    worker.on('message', (m: WorkerReply) => {
      if (m.type !== 'result' && m.type !== 'error') return;
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.type === 'result') w.resolve({ text: m.text, ms: m.ms, emotion: m.emotion, event: m.event });
      else w.reject(new SttError('unavailable', m.error, 'stt'));
    });
    worker.on('error', (e) => this.failAll(e));
    worker.on('exit', () => this.failAll(new Error('the speech recognition thread exited')));
  }

  /** Loads the models named by stt.fast and stt.accurate and gets ready. */
  static start(cfg: SttConfig): Promise<SttEngine> {
    const pick = (role: 'fast' | 'accurate') => {
      const name = cfg[role];
      if (!name) throw new SttError('config', `stt.${role} is not set`, 'stt');
      const pc = cfg.providers[name];
      if (!pc) throw new SttError('config', `stt.${role} = "${name}" but stt.providers.${name} does not exist`, 'stt');
      if (pc.adapter !== 'sherpa' || MODELS[pc.model]?.kind !== 'offline') {
        throw new SttError('config', `stt.${role} must be a local per-utterance model (adapter = "sherpa")`, name);
      }
      return { name, cfg: pc };
    };
    const workerData = { fast: pick('fast'), accurate: pick('accurate') };
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData, execArgv: ['--import', 'tsx'] });
    return new Promise((resolve, reject) => {
      const fail = (e: unknown) => {
        void worker.terminate();
        reject(e instanceof Error ? e : new Error(String(e)));
      };
      worker.once('error', fail);
      worker.once('message', (m: WorkerReply) => {
        worker.off('error', fail);
        if (m.type === 'ready') resolve(new SttEngine(worker, m.loadMs));
        else fail(new SttError('config', m.type === 'fatal' ? m.error : 'could not start speech recognition', 'stt'));
      });
    });
  }

  /** Whether the fast stage is computing. If so, skip the next partial request. */
  get busy(): boolean {
    return this.fastBusy;
  }

  /** Transcribes audio while the person speaks, with the fast model. */
  async partial(samples16k: Float32Array): Promise<SttOutcome> {
    this.fastBusy = true;
    try {
      return await this.ask('fast', samples16k);
    } finally {
      this.fastBusy = false;
    }
  }

  /** Transcribes a finished utterance with the accurate model. */
  final(samples16k: Float32Array): Promise<SttOutcome> {
    return this.ask('accurate', samples16k);
  }

  async close(): Promise<void> {
    await this.worker.terminate();
  }

  private ask(which: 'fast' | 'accurate', samples: Float32Array): Promise<SttOutcome> {
    const id = this.nextId++;
    // The buffer moves to the worker, so send a copy (this side still uses the array)
    const copy = samples.slice();
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, which, samples: copy } satisfies WorkerRequest, [copy.buffer]);
    });
  }

  private failAll(e: Error): void {
    for (const w of this.waiting.values()) w.reject(e);
    this.waiting.clear();
  }
}
