/** Brings each engine's audio format to 48 kHz stereo 16-bit. */

export const OUT_RATE = 48_000;
export const OUT_CHANNELS = 2;
export const pcmMs = (pcm48kStereo: Buffer) => (pcm48kStereo.length / (OUT_RATE * OUT_CHANNELS * 2)) * 1000;

export type Wav = { rate: number; channels: number; samples: Int16Array };

/** Reads a 16-bit PCM WAV (extra chunks are skipped). */
export function parseWav(buf: Buffer): Wav {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file');
  }
  let rate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (format !== 1 || bits !== 16 || channels < 1 || rate < 1) {
        throw new Error(`unsupported WAV (format ${format}, ${bits}-bit, ${channels} ch, ${rate} Hz)`);
      }
      // Read what is actually there even when the length is broken (0xFFFFFFFF, ...)
      const end = Math.min(body + size, buf.length);
      const n = Math.floor((end - body) / 2);
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(body + i * 2);
      return { rate, channels, samples };
    }
    off = body + size + (size % 2);
  }
  throw new Error('the WAV has no audio data');
}

/** Any rate and channel count to 48 kHz stereo. Linear interpolation (enough for voice). */
export function to48kStereo(wav: Wav, volume = 1): Buffer {
  const { rate, channels, samples } = wav;
  const inFrames = Math.floor(samples.length / channels);
  if (inFrames === 0) return Buffer.alloc(0);
  const outFrames = Math.round((inFrames * OUT_RATE) / rate);
  const out = Buffer.alloc(outFrames * OUT_CHANNELS * 2);
  const at = (frame: number, ch: number) => samples[Math.min(frame, inFrames - 1) * channels + Math.min(ch, channels - 1)]!;
  const clamp = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * volume)));
  for (let i = 0; i < outFrames; i++) {
    const pos = (i * rate) / OUT_RATE;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const l = at(i0, 0) * (1 - frac) + at(i0 + 1, 0) * frac;
    const r = channels > 1 ? at(i0, 1) * (1 - frac) + at(i0 + 1, 1) * frac : l;
    out.writeInt16LE(clamp(l), i * 4);
    out.writeInt16LE(clamp(r), i * 4 + 2);
  }
  return out;
}

export const silence48kStereo = (ms: number) => Buffer.alloc(Math.round((OUT_RATE * ms) / 1000) * OUT_CHANNELS * 2);
