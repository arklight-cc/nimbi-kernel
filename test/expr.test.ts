import { describe, expect, it } from 'vitest';
import { expectAt, formula } from '../src/index.ts';

describe('formulas written in the settings', () => {
  it('reads numbers, x, pi, e, + - * / ^, brackets and the listed functions', () => {
    expect(formula('x*x*x*(x*(x*6-15)+10)')(0.5)).toBeCloseTo(0.5, 12);
    expect(formula('2^3^2')(0)).toBe(512); // right to left
    expect(formula('-x^2')(3)).toBe(-9);
    expect(formula('sin(pi*x)^2')(0.5)).toBeCloseTo(1, 12);
    expect(formula('min(x, 0.6 + 0.4*tanh(max(0, x-0.6)/0.4))')(0.3)).toBeCloseTo(0.3, 12);
    expect(formula('clamp(x, 0, 1) + 1.5e-1')(2)).toBeCloseTo(1.15, 12);
    expect(formula('1/x')(0)).toBe(0); // nothing endless gets out
  });
  it('runs nothing else: names and signs it does not know are refused', () => {
    for (const bad of ['alert(1)', 'x;x', 'constructor', 'x.y', '[x]', 'x = 1', '', '(x', 'min(x)', 'x x', 'process', '`x`'])
      expect(() => formula(bad), bad).toThrow(/the formula/);
  });
  it('says when a formula does not start or end where it must', () => {
    expect(() => expectAt('x^3', 0, 0, 'path')).not.toThrow();
    expect(() => expectAt('x+0.5', 0, 0, 'path')).toThrow(/path.*at x = 0/);
  });
});
