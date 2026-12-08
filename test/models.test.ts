import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MODELS_ENV, modelsDir, shareModels } from '../src/index.ts';

const put = (file: string, text: string) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
};

describe('the shared models folder', () => {
  const was = process.env[MODELS_ENV];
  afterEach(() => {
    if (was === undefined) delete process.env[MODELS_ENV];
    else process.env[MODELS_ENV] = was;
  });

  it('is NIMBI_MODELS when set, else data/models', () => {
    delete process.env[MODELS_ENV];
    expect(modelsDir('embed')).toBe(join('data', 'models', 'embed'));
    process.env[MODELS_ENV] = join(tmpdir(), 'm');
    expect(modelsDir('embed')).toBe(join(tmpdir(), 'm', 'embed'));
  });

  it("a character's own models move in; one the shared folder has already stays where it is", () => {
    const root = mkdtempSync(join(tmpdir(), 'models-'));
    const own = join(root, 'char', 'data', 'models');
    const shared = join(root, 'home', 'models');
    put(join(shared, 'embed', 'a', 'model.onnx'), 'shared a');
    put(join(own, 'embed', 'a', 'model.onnx'), 'own a');
    put(join(own, 'embed', 'b', 'model.onnx'), 'b');
    put(join(own, 'sense-voice', 'model.onnx'), 'sv');
    const r = shareModels(own, shared);
    expect(r.moved.sort()).toEqual(['embed/b', 'sense-voice']);
    expect(r.twice).toEqual(['embed/a/model.onnx']);
    expect(readFileSync(join(shared, 'embed', 'a', 'model.onnx'), 'utf8')).toBe('shared a');
    expect(readFileSync(join(shared, 'embed', 'b', 'model.onnx'), 'utf8')).toBe('b');
    expect(existsSync(join(own, 'sense-voice'))).toBe(false);
    expect(existsSync(join(own, 'embed', 'a', 'model.onnx'))).toBe(true);
  });

  it('with no shared folder yet, the whole folder moves', () => {
    const root = mkdtempSync(join(tmpdir(), 'models-'));
    const own = join(root, 'data', 'models');
    put(join(own, 'x', 'f'), '1');
    expect(shareModels(own, join(root, 'home', 'models'))).toEqual({ moved: ['(all)'], twice: [] });
    expect(existsSync(join(root, 'home', 'models', 'x', 'f'))).toBe(true);
    expect(shareModels(own, join(root, 'home', 'models'))).toEqual({ moved: [], twice: [] });
  });
});
