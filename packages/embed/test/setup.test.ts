import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceScore, pickDevice, readChoice, type DeviceChoiceFile } from '../src/setup.ts';

describe('choosing GPU or CPU', () => {
  it('picks the faster by search time plus synthesis delay', () => {
    // Close to a real measurement: the GPU searched slower and delayed synthesis too
    expect(pickDevice([
      { device: 'gpu', searchMs: 101, ttsDelayMs: 129 },
      { device: 'cpu', searchMs: 31, ttsDelayMs: 28 },
    ])).toBe('cpu');
    // Even when the GPU searches faster, a large synthesis delay means the CPU
    expect(pickDevice([
      { device: 'gpu', searchMs: 10, ttsDelayMs: 200 },
      { device: 'cpu', searchMs: 40, ttsDelayMs: 20 },
    ])).toBe('cpu');
    expect(pickDevice([
      { device: 'gpu', searchMs: 8, ttsDelayMs: 5 },
      { device: 'cpu', searchMs: 40, ttsDelayMs: 20 },
    ])).toBe('gpu');
  });

  it('ignores synthesis getting faster (a negative delay)', () => {
    expect(deviceScore({ device: 'cpu', searchMs: 30, ttsDelayMs: -50 })).toBe(30);
  });

  it('never picks a device that failed; the CPU when both failed', () => {
    expect(pickDevice([{ device: 'gpu', error: 'no DirectML' }, { device: 'cpu', searchMs: 30 }])).toBe('cpu');
    expect(pickDevice([{ device: 'gpu', searchMs: 30 }, { device: 'cpu', error: 'x' }])).toBe('gpu');
    expect(pickDevice([{ device: 'gpu', error: 'x' }, { device: 'cpu', error: 'y' }])).toBe('cpu');
  });

  it('uses a saved choice only for the same model, OS and core count', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'embed-')), 'choice.json');
    expect(readChoice(path, { model: 'bge-m3', threads: 2 })).toBeNull();
    const c: DeviceChoiceFile = {
      model: 'bge-m3', platform: process.platform, threads: 2, device: 'gpu',
      measuredAt: '2026-11-16T00:00:00Z', withTts: true, results: [],
    };
    writeFileSync(path, JSON.stringify(c));
    expect(readChoice(path, { model: 'bge-m3', threads: 2 })?.device).toBe('gpu');
    expect(readChoice(path, { model: 'ruri-v3-310m', threads: 2 })).toBeNull();
    expect(readChoice(path, { model: 'bge-m3', threads: 4 })).toBeNull();
    writeFileSync(path, '{broken');
    expect(readChoice(path, { model: 'bge-m3', threads: 2 })).toBeNull();
  });
});
