/**
 * A formula written in the settings, as text (e.g. "x*x*x*(x*(x*6-15)+10)"), read by this small reader of its
 * own and never run as code (a body.json may be passed on): numbers, `x`, `pi`, `e`, + - * / ^ and brackets,
 * and the functions below. Anything else is refused with where it went wrong. In the kernel because more than one
 * package reads formulas from the same settings (nimbi-motion's swings, nimbi-body's softLimit). Also its own
 * entry, `@arklight/nimbi-kernel/expr`, for pages: it needs nothing of Node.
 */

const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  tanh: Math.tanh,
  exp: Math.exp,
  log: Math.log,
  sqrt: Math.sqrt,
  abs: Math.abs,
  sign: Math.sign,
  floor: Math.floor,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
  clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
};
const ARITY: Record<string, [number, number]> = { min: [2, 8], max: [2, 8], pow: [2, 2], clamp: [3, 3] };
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

export type Formula = (x: number) => number;

const cache = new Map<string, Formula>();

/** The formula `text` of x; throws, saying where, when it cannot be read. */
export function formula(text: string): Formula {
  const hit = cache.get(text);
  if (hit) return hit;
  if (text.length > 300) throw new Error('a formula of at most 300 characters');
  const toks = text.match(/\s*(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+|[-+*/^(),]|\S)/gi)?.map((t) => t.trim()) ?? [];
  let i = 0;
  const peek = () => toks[i];
  const fail = (why: string): never => {
    throw new Error(`the formula "${text}": ${why}${i < toks.length ? ` at "${toks[i]}"` : ' at the end'}`);
  };
  const take = (t: string) => (peek() === t ? (i++, true) : false);
  type Node = (x: number) => number;
  // sum := term (('+'|'-') term)*; term := power (('*'|'/') power)*; power := unary ('^' power)?
  const sum = (): Node => {
    let a = term();
    for (;;) {
      if (take('+')) { const l = a, r = term(); a = (x) => l(x) + r(x); }
      else if (take('-')) { const l = a, r = term(); a = (x) => l(x) - r(x); }
      else return a;
    }
  };
  const term = (): Node => {
    let a = unary();
    for (;;) {
      if (take('*')) { const l = a, r = unary(); a = (x) => l(x) * r(x); }
      else if (take('/')) { const l = a, r = unary(); a = (x) => l(x) / r(x); }
      else return a;
    }
  };
  const unary = (): Node => {
    if (take('-')) { const a = unary(); return (x) => -a(x); }
    if (take('+')) return unary();
    return power();
  };
  const power = (): Node => {
    const a = atom();
    if (take('^')) { const b = unary(); return (x) => a(x) ** b(x); }
    return a;
  };
  const atom = (): Node => {
    const t = peek();
    if (t === undefined) return fail('something missing');
    if (take('(')) {
      const a = sum();
      if (!take(')')) fail('a ")" missing');
      return a;
    }
    if (/^(\d|\.\d)/.test(t)) {
      i++;
      const n = Number(t);
      if (!Number.isFinite(n)) fail('not a number');
      return () => n;
    }
    if (/^[a-z]+$/i.test(t)) {
      i++;
      const name = t.toLowerCase();
      if (name === 'x') return (x) => x;
      if (Object.hasOwn(CONSTS, name)) { const c = CONSTS[name]!; return () => c; }
      const f = Object.hasOwn(FUNCS, name) ? FUNCS[name] : undefined;
      if (!f) { i--; return fail(`no such name (x, pi, e, ${Object.keys(FUNCS).join(', ')})`); }
      if (!take('(')) fail(`"${name}" wants its value in brackets`);
      const args: Node[] = [sum()];
      while (take(',')) args.push(sum());
      if (!take(')')) fail('a ")" missing');
      const [lo, hi] = ARITY[name] ?? [1, 1];
      if (args.length < lo || args.length > hi) { i--; fail(`"${name}" wants ${lo === hi ? lo : `${lo} to ${hi}`} value${hi > 1 ? 's' : ''}`); }
      return (x) => f(...args.map((g) => g(x)));
    }
    return fail('not understood');
  };
  if (toks.length === 0) fail('empty');
  const root = sum();
  if (i < toks.length) fail('more than one formula');
  const out: Formula = (x) => {
    const v = root(x);
    return Number.isFinite(v) ? v : 0;
  };
  cache.set(text, out);
  return out;
}

/** Checks that f gives `want` at x (to 0.01), for formulas that must start or end at a place (no jump). */
export function expectAt(text: string, x: number, want: number, what: string): void {
  const v = formula(text)(x);
  if (!(Math.abs(v - want) <= 0.01)) throw new Error(`${what}: "${text}" gives ${Number(v.toFixed(3))} at x = ${x}, it must give ${want} there (else she jumps)`);
}
