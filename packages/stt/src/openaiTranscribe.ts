import type { SttProviderConfig } from './config.ts';
import { SttError, type SttProvider, type SttRequest, type SttResult } from './types.ts';

/**
 * Talks the OpenAI transcription API shape (POST /audio/transcriptions).
 * Works with OpenAI itself and with local transcription servers that offer the same API.
 */
export class OpenAiTranscribeProvider implements SttProvider {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(
    readonly name: string,
    private readonly cfg: SttProviderConfig,
    env: Record<string, string | undefined>,
  ) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.apiKey = cfg.apiKeyEnv ? (env[cfg.apiKeyEnv] ?? '') : '';
  }

  async transcribe(req: SttRequest): Promise<SttResult> {
    if (!this.baseUrl) throw this.err('config', `stt.providers.${this.name}.baseUrl is not set`);
    if (!this.cfg.model) throw this.err('config', `stt.providers.${this.name}.model is not set`);
    if (this.cfg.apiKeyEnv && !this.apiKey) {
      throw this.err('auth', `${this.cfg.apiKeyEnv} is not set in .env`);
    }

    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(req.wav)], { type: 'audio/wav' }), 'audio.wav');
    form.set('model', this.cfg.model);
    if (this.cfg.language) form.set('language', this.cfg.language);
    form.set('response_format', 'json');
    for (const [k, v] of Object.entries(this.cfg.options)) form.set(k, String(v));

    const timeout = AbortSignal.timeout(this.cfg.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
        body: form,
        signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
      });
    } catch (e) {
      if (req.signal?.aborted) throw e;
      const why = timeout.aborted ? `no response within ${this.cfg.timeoutMs} ms` : 'cannot connect';
      throw this.err('unavailable', `${why} (${this.baseUrl})`);
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      const s = res.status;
      if (s === 401 || s === 403) throw this.err('auth', `authentication failed (${s}). ${detail}`);
      if (s === 429) throw this.err('rate_limited', `rate limited. ${detail}`);
      if (s >= 500) throw this.err('unavailable', `endpoint error (${s}). ${detail}`);
      throw this.err('bad_response', `request rejected (${s}). ${detail}`);
    }
    const body: any = await res.json().catch(() => null);
    if (typeof body?.text !== 'string') throw this.err('bad_response', 'the response has no transcription');
    return { text: body.text.trim() };
  }

  private err(kind: SttError['kind'], message: string): SttError {
    return new SttError(kind, message, this.name);
  }
}
