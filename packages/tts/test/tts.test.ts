import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseSection } from '@arklight/nimbi-kernel';
import { JitterTts, parseWav, pcmMs, registerTtsAdapter, to48kStereo, ttsConfigSchema, TtsRegistry, type TtsProvider, type TtsRequest } from '../src/index.ts';

/** A WAV at the given rate and channel count whose values just count up. */
function makeWav(rate: number, channels: number, frames: number, extraChunk = false): Buffer {
  const data = Buffer.alloc(frames * channels * 2);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(((i * 10) % 20000) + c * 1000, (i * channels + c) * 2);
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(rate, 12); fmt.writeUInt32LE(rate * channels * 2, 16); fmt.writeUInt16LE(channels * 2, 20); fmt.writeUInt16LE(16, 22);
  const junk = extraChunk ? Buffer.concat([Buffer.from('LIST'), Buffer.from([3, 0, 0, 0]), Buffer.from([1, 2, 3, 0])]) : Buffer.alloc(0);
  const dh = Buffer.alloc(8); dh.write('data', 0); dh.writeUInt32LE(data.length, 4);
  const body = Buffer.concat([Buffer.from('WAVE'), fmt, junk, dh, data]);
  const riff = Buffer.alloc(8); riff.write('RIFF', 0); riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

type Rec = { method: string; url: string; body: any };
let closers: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closers.map((c) => c())); closers = []; });

async function engine(wav: Buffer, opts: { speakers?: unknown; status?: number; queryExtra?: Record<string, unknown> } = {}) {
  const requests: Rec[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = ''; for await (const c of req) raw += c;
    const url = req.url ?? '';
    requests.push({ method: req.method ?? '', url, body: raw ? JSON.parse(raw) : undefined });
    if (opts.status) { res.writeHead(opts.status); res.end('boom'); return; }
    if (url.startsWith('/speakers')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(opts.speakers ?? [{ name: 'Someone', styles: [{ name: 'Normal', id: 888753760 }, { name: 'Happy', id: 888753761 }] }]));
    } else if (url.startsWith('/audio_query')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accent_phrases: [], speedScale: 1, pitchScale: 0, intonationScale: 1, volumeScale: 1, prePhonemeLength: 0.1, postPhonemeLength: 0.1, outputSamplingRate: 44100, outputStereo: false, ...opts.queryExtra }));
    } else if (url.startsWith('/synthesis')) {
      res.writeHead(200, { 'content-type': 'audio/wav' }); res.end(wav);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

const parse = (raw: unknown) => parseSection(ttsConfigSchema, raw, 'tts');
const registry = (providers: Record<string, unknown>, active = '') => new TtsRegistry(parse({ active, providers }));

describe('audio format', () => {
  it('turns 24 kHz mono into 48 kHz stereo (same length, same sound on both sides)', () => {
    const out = to48kStereo(parseWav(makeWav(24000, 1, 2400)));
    expect(pcmMs(out)).toBe(100);
    expect(out.readInt16LE(0)).toBe(0);
    expect(out.readInt16LE(4)).toBe(5); // interpolated between 0 and 10
    expect(out.readInt16LE(8)).toBe(10);
    expect(out.readInt16LE(8)).toBe(out.readInt16LE(10));
  });

  it('handles 44.1 kHz stereo and skips extra chunks', () => {
    const w = parseWav(makeWav(44100, 2, 4410, true));
    expect(w).toMatchObject({ rate: 44100, channels: 2 });
    const out = to48kStereo(w);
    expect(Math.round(pcmMs(out))).toBe(100);
    expect(out.readInt16LE(2) - out.readInt16LE(0)).toBe(1000); // left and right stay separate
  });

  it('volume never goes out of range', () => {
    const out = to48kStereo({ rate: 48000, channels: 1, samples: new Int16Array([30000, -30000]) }, 2);
    expect(out.readInt16LE(0)).toBe(32767);
    expect(out.readInt16LE(4)).toBe(-32768);
  });

  it('rejects non-WAV data with a clear message', () => {
    expect(() => parseWav(Buffer.from('not a wav file at all'))).toThrow(/not a WAV file/);
  });
});

describe('VOICEVOX-compatible engines (AivisSpeech, VOICEVOX)', () => {
  it('default endpoints: AivisSpeech on 10101, VOICEVOX on 50021', async () => {
    // Never connects to a real engine (even on a PC running AivisSpeech, the connection is made to fail)
    const asked: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      asked.push(String(url));
      throw new TypeError('fetch failed');
    });
    try {
      const reg = registry({ a: { preset: 'aivisspeech', timeoutMs: 300 }, v: { preset: 'voicevox', timeoutMs: 300 } });
      await expect(reg.provider('a').listVoices()).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/10101.*Is AivisSpeech running/) });
      await expect(reg.provider('v').listVoices()).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringMatching(/50021.*Is VOICEVOX running/) });
      expect(asked.map((u) => new URL(u).origin)).toEqual(['http://127.0.0.1:10101', 'http://127.0.0.1:50021']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('builds the reading, rewrites the performance values, synthesizes, and returns 48 kHz stereo', async () => {
    const e = await engine(makeWav(44100, 1, 44100));
    const p = registry({ x: { baseUrl: e.baseUrl, voice: 888753760 } }, 'x').active();
    const clip = await p.synth({ text: 'hello there', style: { speed: 1.15, pitch: 0.02, intonation: 1.2, prePauseMs: 600 } });

    expect(Math.round(clip.durationMs)).toBe(1600); // 1000 ms of sound + 600 ms pause before
    expect(clip.pcm48kStereo.subarray(0, 48000 * 4 * 0.6).every((b) => b === 0)).toBe(true);

    const [query, synth] = e.requests;
    expect(query!.url).toBe(`/audio_query?${new URLSearchParams({ text: 'hello there', speaker: '888753760' })}`);
    expect(synth!.url).toBe('/synthesis?speaker=888753760');
    expect(synth!.body).toMatchObject({ speedScale: 1.15, pitchScale: 0.02, intonationScale: 1.2, volumeScale: 1, accent_phrases: [] });
  });

  it('without a voice, uses the first in the list and does not ask again', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const p = registry({ x: { baseUrl: e.baseUrl } }).provider('x');
    expect(await p.listVoices()).toEqual([{ id: '888753760', name: 'Someone (Normal)' }, { id: '888753761', name: 'Someone (Happy)' }]);
    await p.synth({ text: 'a' });
    await p.synth({ text: 'b' });
    expect(e.requests.filter((r) => r.url.startsWith('/speakers'))).toHaveLength(2); // the listVoices above and the first synthesis
    expect(e.requests.filter((r) => r.url.startsWith('/synthesis')).every((r) => r.url.endsWith('speaker=888753760'))).toBe(true);
  });

  it('a sentence can use another voice (style)', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const p = registry({ x: { baseUrl: e.baseUrl, voice: '888753760' } }).provider('x');
    await p.synth({ text: 'teasing', voice: '888753764' });
    await p.synth({ text: 'normal' });
    const synths = e.requests.filter((r) => r.url.startsWith('/synthesis')).map((r) => r.url);
    expect(synths).toEqual(['/synthesis?speaker=888753764', '/synthesis?speaker=888753760']);
    expect(e.requests.filter((r) => r.url.startsWith('/audio_query'))[0]!.url).toMatch(/speaker=888753764$/);
  });

  it('maps performance moves to voices (styles); unmapped moves use the usual voice', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const p = registry({ x: { baseUrl: e.baseUrl, voice: 888753760, voices: { tease: 888753764, deflate: '888753765' } } }).provider('x');
    await p.synth({ text: 'a', move: 'tease' });
    await p.synth({ text: 'b', move: 'deflate' });
    await p.synth({ text: 'c', move: 'react' });
    await p.synth({ text: 'd', move: 'tease', voice: '1' });
    const used = e.requests.filter((r) => r.url.startsWith('/synthesis')).map((r) => r.url.split('=')[1]);
    expect(used).toEqual(['888753764', '888753765', '888753760', '1']);
  });

  it('passes pitch by default; it can be turned off to favour speed', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const sent = async (cfg: Record<string, unknown>) => {
      await registry({ x: { baseUrl: e.baseUrl, voice: '1', ...cfg } }).provider('x').synth({ text: 'a', style: { pitch: 0.05, speed: 1.1 } });
      return e.requests.at(-1)!.body;
    };
    expect(await sent({ preset: 'aivisspeech' })).toMatchObject({ pitchScale: 0.05, speedScale: 1.1 });
    expect(await sent({ preset: 'voicevox' })).toMatchObject({ pitchScale: 0.05 });
    expect(await sent({ preset: 'aivisspeech', usePitch: false })).toMatchObject({ pitchScale: 0, speedScale: 1.1 });
  });

  it('passes pacing dynamics only to engines that have it (AivisSpeech)', async () => {
    const plain = await engine(makeWav(24000, 1, 240));
    await registry({ x: { baseUrl: plain.baseUrl, voice: '1' } }).provider('x').synth({ text: 'a', style: { dynamics: 1.5 } });
    expect(plain.requests.at(-1)!.body.tempoDynamicsScale).toBeUndefined();

    const aivis = await engine(makeWav(24000, 1, 240), { queryExtra: { tempoDynamicsScale: 1 } });
    await registry({ x: { baseUrl: aivis.baseUrl, voice: '1' } }).provider('x').synth({ text: 'a', style: { dynamics: 1.5 } });
    expect(aivis.requests.at(-1)!.body.tempoDynamicsScale).toBe(1.5);
  });

  it('engine-specific options go on last', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    await registry({ x: { baseUrl: e.baseUrl, voice: '1', options: { pauseLengthScale: 0.8 } } }).provider('x').synth({ text: 'a' });
    expect(e.requests.at(-1)!.body.pauseLengthScale).toBe(0.8);
  });

  it('tells an engine error apart from an engine without voices', async () => {
    const bad = await engine(makeWav(24000, 1, 240), { status: 500 });
    await expect(registry({ x: { baseUrl: bad.baseUrl, voice: '1' } }).provider('x').synth({ text: 'a' })).rejects.toMatchObject({ kind: 'unavailable' });
    const empty = await engine(makeWav(24000, 1, 240), { speakers: [] });
    await expect(registry({ x: { baseUrl: empty.baseUrl } }).provider('x').synth({ text: 'a' })).rejects.toMatchObject({ kind: 'config', message: expect.stringMatching(/no voices/) });
  });

  it('can be cancelled by a barge-in', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const ac = new AbortController(); ac.abort();
    await expect(registry({ x: { baseUrl: e.baseUrl, voice: '1' } }).provider('x').synth({ text: 'a', signal: ac.signal })).rejects.toThrow();
  });
});

const fakeEngine = () => {
  const calls: TtsRequest[] = [];
  let fail = false;
  const inner: TtsProvider = {
    name: 'fake',
    listVoices: async () => [],
    synth: async (req) => {
      calls.push(req);
      if (fail) throw new Error('down');
      return { pcm48kStereo: Buffer.alloc(1000, calls.length), durationMs: 5 };
    },
  };
  return { inner, calls, setFail: (v: boolean) => (fail = v) };
};

describe('delivery jitter', () => {
  const amount = { speed: 0.04, pitch: 0.01, intonation: 0.08, dynamics: 0.4 };

  it('varies within the set range around the requested performance', async () => {
    const f = fakeEngine();
    const seq = [0, 0.5, 1 - 1e-9, 0]; // random: min, middle, max, min
    let i = 0;
    const j = new JitterTts(f.inner, amount, () => seq[i++ % seq.length]!);
    await j.synth({ text: 'a', move: 'tease', voice: '7', style: { speed: 1.15, pitch: 0.02, intonation: 1.2, prePauseMs: 300 } });
    const st = f.calls[0]!.style!;
    expect(st.speed).toBeCloseTo(1.15 - 0.04);
    expect(st.pitch).toBeCloseTo(0.02);
    expect(st.intonation).toBeCloseTo(1.2 + 0.08);
    expect(st.dynamics).toBeCloseTo(1 - 0.4);
    expect(st.prePauseMs).toBe(300); // pauses and volume do not vary
    expect(f.calls[0]).toMatchObject({ text: 'a', move: 'tease', voice: '7' });
  });

  it('the same sentence sounds different every time', async () => {
    const f = fakeEngine();
    const j = new JitterTts(f.inner, amount);
    for (let k = 0; k < 20; k++) await j.synth({ text: 'huh' });
    const speeds = new Set(f.calls.map((c) => c.style!.speed));
    expect(speeds.size).toBeGreaterThan(15);
    for (const c of f.calls) {
      expect(Math.abs(c.style!.speed! - 1)).toBeLessThanOrEqual(0.04 + 1e-9);
      expect(Math.abs(c.style!.pitch!)).toBeLessThanOrEqual(0.01 + 1e-9);
      expect(Math.abs(c.style!.intonation! - 1)).toBeLessThanOrEqual(0.08 + 1e-9);
    }
  });

  it('items set to 0 do not vary', async () => {
    const f = fakeEngine();
    await new JitterTts(f.inner, { speed: 0, pitch: 0, intonation: 0, dynamics: 0 }).synth({ text: 'a', style: { speed: 1.1 } });
    expect(f.calls[0]!.style).toMatchObject({ speed: 1.1, pitch: 0, intonation: 1, dynamics: 1 });
  });

  it('the configured conversation voice synthesizes the same sentence with different values each time', async () => {
    const e = await engine(makeWav(24000, 1, 240));
    const voice = new TtsRegistry(parse({ active: 'x', providers: { x: { baseUrl: e.baseUrl, voice: '1' } } })).voice();
    for (let k = 0; k < 5; k++) await voice.synth({ text: 'huh' });
    const sent = e.requests.filter((r) => r.url.startsWith('/synthesis')).map((r) => r.body.speedScale);
    expect(sent).toHaveLength(5); // synthesized every time (no reuse)
    expect(new Set(sent).size).toBeGreaterThan(3);
  });
});

describe('adding engines', () => {
  it('a registered kind can be chosen with adapter in the config', async () => {
    registerTtsAdapter('beep', (name) => ({
      name,
      synth: async () => ({ pcm48kStereo: Buffer.alloc(3840), durationMs: 20 }),
      listVoices: async () => [{ id: '1', name: 'beep' }],
    }));
    const p = registry({ mine: { adapter: 'beep' } }, 'mine').active();
    expect((await p.synth({ text: 'x' })).durationMs).toBe(20);
  });

  it('unknown kinds and missing endpoints are config errors', () => {
    expect(() => registry({ x: { adapter: 'nope' } }).provider('x')).toThrow(/not supported.*voicevox/);
    expect(() => parse({ active: 'ghost', providers: {} })).toThrow(/tts\.providers\.ghost/);
    expect(() => registry({}).active()).toThrow(/tts\.active is not set/);
  });
});
