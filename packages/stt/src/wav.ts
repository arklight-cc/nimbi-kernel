/** Turns a 16-bit PCM WAV into mono samples in -1..1 (what speech recognition takes). */
export function wavToMono(buf: Buffer): { sampleRate: number; samples: Float32Array } {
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
      const end = Math.min(body + size, buf.length);
      const frames = Math.floor((end - body) / (2 * channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += buf.readInt16LE(body + (i * channels + c) * 2);
        samples[i] = sum / channels / 32768;
      }
      return { sampleRate: rate, samples };
    }
    off = body + size + (size % 2);
  }
  throw new Error('the WAV has no audio data');
}

/** The sample rate speech recognition models expect. */
export const STT_RATE = 16_000;

/**
 * Converts mono audio at any rate to 16 kHz.
 * When downsampling, each span is averaged before decimating so high frequencies do not alias into noise.
 */
export function to16k(samples: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === STT_RATE) return samples;
  const ratio = sampleRate / STT_RATE;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  if (ratio > 1) {
    for (let i = 0; i < out.length; i++) {
      const from = Math.floor(i * ratio);
      const to = Math.min(samples.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = from; j < to; j++) sum += samples[j]!;
      out[i] = sum / (to - from);
    }
  } else {
    for (let i = 0; i < out.length; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      out[i] = samples[i0]! * (1 - frac) + (samples[Math.min(i0 + 1, samples.length - 1)] ?? 0) * frac;
    }
  }
  return out;
}

/**
 * Cleans up recognition results. Some models put spaces between CJK characters; those are removed
 * (spaces between Latin words stay).
 */
export function tidyCjk(text: string): string {
  const cjk = '\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef';
  return text
    .trim()
    .replace(new RegExp(`(?<=[${cjk}])\\s+(?=[${cjk}])`, 'g'), '')
    .replace(new RegExp(`(?<=[${cjk}])\\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\\s+(?=[${cjk}])`, 'g'), '');
}
