import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { tsxExecArgv } from '../src/index.ts';

describe('child processes', () => {
  it('load tsx by an absolute file URL (found from the kernel, not the current folder)', () => {
    const [flag, url] = tsxExecArgv();
    expect(flag).toBe('--import');
    expect(url).toMatch(/^file:\/\//);
    expect(existsSync(fileURLToPath(url!))).toBe(true);
  });
});
