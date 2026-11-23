import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSection } from '@arklight/nimbi-kernel';
import { charErrorRate, normalizeForScore, sttConfigSchema, SttRegistry } from '../src/index.ts';

let closers: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closers.map((c) => c())); closers = []; });

async function api(status: number, body: unknown) {
  const seen: { url: string; auth?: string; contentType?: string; raw: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    seen.push({ url: req.url ?? '', auth: req.headers.authorization, contentType: req.headers['content-type'], raw: Buffer.concat(chunks).toString('latin1') });
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}
const registry = (providers: Record<string, unknown>, env = {}) => new SttRegistry(parseSection(sttConfigSchema, { providers }, 'stt'), env);
const wav = Buffer.from('RIFFxxxxWAVEdata');

describe('transcription API', () => {
  it('sends audio, model and language and returns the text', async () => {
    const a = await api(200, { text: ' wait a moment ' });
    const p = registry({ o: { baseUrl: a.baseUrl, apiKeyEnv: 'K', model: 'some-model', language: 'en', options: { temperature: 0 } } }, { K: 'sk' }).provider('o');
    expect(await p.transcribe({ wav })).toEqual({ text: 'wait a moment' });
    const r = a.seen[0]!;
    expect(r.url).toBe('/v1/audio/transcriptions');
    expect(r.auth).toBe('Bearer sk');
    expect(r.contentType).toMatch(/^multipart\/form-data/);
    for (const part of ['name="file"; filename="audio.wav"', 'name="model"\r\n\r\nsome-model', 'name="language"\r\n\r\nen', 'name="temperature"\r\n\r\n0', 'RIFFxxxxWAVEdata']) {
      expect(r.raw).toContain(part);
    }
  });

  it('sends no language when none is set (the model detects it)', async () => {
    const a = await api(200, { text: 'yes' });
    await registry({ o: { baseUrl: a.baseUrl, model: 'm' } }).provider('o').transcribe({ wav });
    expect(a.seen[0]!.raw).not.toContain('name="language"');
  });

  it('calls a local server without a key', async () => {
    const a = await api(200, { text: 'yes' });
    await registry({ l: { baseUrl: a.baseUrl, model: 'm' } }).provider('l').transcribe({ wav });
    expect(a.seen[0]!.auth).toBeUndefined();
  });

  it('reports missing settings by name before sending', async () => {
    await expect(registry({ a: { model: 'm' } }).provider('a').transcribe({ wav })).rejects.toMatchObject({ kind: 'config', message: expect.stringMatching(/baseUrl/) });
    await expect(registry({ a: { baseUrl: 'http://x/v1' } }).provider('a').transcribe({ wav })).rejects.toMatchObject({ kind: 'config', message: expect.stringMatching(/model/) });
    await expect(registry({ a: { baseUrl: 'http://x/v1', model: 'm', apiKeyEnv: 'K' } }).provider('a').transcribe({ wav })).rejects.toMatchObject({ kind: 'auth', message: expect.stringMatching(/K is not set in \.env/) });
  });

  it.each([[401, 'auth'], [429, 'rate_limited'], [500, 'unavailable'], [400, 'bad_response']] as const)('HTTP %i becomes %s', async (status, kind) => {
    const a = await api(status, { error: 'x' });
    await expect(registry({ o: { baseUrl: a.baseUrl, model: 'm' } }).provider('o').transcribe({ wav })).rejects.toMatchObject({ kind });
  });
});

describe('error rate', () => {
  it('ignores punctuation, spaces and full/half width (Latin and CJK)', () => {
    expect(normalizeForScore('Wait, go back to that!')).toBe('waitgobacktothat');
    expect(normalizeForScore('ちょっと 待って、さっきの話に戻って！')).toBe('ちょっと待ってさっきの話に戻って');
    expect(charErrorRate('ちょっと待って。', 'ちょっと 待って')).toBe(0);
    expect(charErrorRate('ＡＢＣ１２３', 'abc123')).toBe(0);
  });

  it('counts substitutions, insertions and deletions', () => {
    expect(charErrorRate('abcde', 'abcde')).toBe(0);
    expect(charErrorRate('abcde', 'abcdx')).toBeCloseTo(0.2);
    expect(charErrorRate('abcde', 'abde')).toBeCloseTo(0.2);
    expect(charErrorRate('abcde', 'abccde')).toBeCloseTo(0.2);
    expect(charErrorRate('abcde', '')).toBe(1);
  });
});
