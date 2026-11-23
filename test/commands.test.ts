import { describe, expect, it } from 'vitest';
import { CommandRegistry, parseArgs, promptFor, tokenize, type Permission, type Session } from '../src/index.ts';

const session = (...p: Permission[]): Session => ({ permissions: new Set(p) });

async function run(reg: CommandRegistry, line: string, s: Session = session('observe', 'talk', 'control', 'memory', 'admin')) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await reg.exec(line, s, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err };
}

describe('tokenize', () => {
  it('splits like a shell', () => {
    expect(tokenize('say  hello   world')).toEqual(['say', 'hello', 'world']);
    expect(tokenize(`say "hello world" 'it''s' a\\ b`)).toEqual(['say', 'hello world', 'its', 'a b']);
    expect(tokenize('say "a \\"quoted\\" word"')).toEqual(['say', 'a "quoted" word']);
    expect(tokenize(`say ''`)).toEqual(['say', '']);
    expect(tokenize('say こんにちは')).toEqual(['say', 'こんにちは']);
    expect(tokenize('   ')).toEqual([]);
  });

  it('rejects an unclosed quote', () => {
    expect(() => tokenize('say "hello')).toThrow('unclosed " quote');
    expect(() => tokenize('say \\')).toThrow('backslash');
  });
});

describe('parseArgs', () => {
  const opts = [
    { name: 'lines', short: 'n', value: true, summary: '' },
    { name: 'follow', short: 'f', summary: '' },
    { name: 'verbose', short: 'v', summary: '' },
  ];

  it('reads long and short options in every form', () => {
    expect(parseArgs(['--lines=5', 'x'], opts)).toEqual({ args: ['x'], opts: { lines: '5' } });
    expect(parseArgs(['--lines', '5', '--follow'], opts).opts).toEqual({ lines: '5', follow: true });
    expect(parseArgs(['-fv', '-n5'], opts).opts).toEqual({ follow: true, verbose: true, lines: '5' });
    expect(parseArgs(['-fn', '7'], opts).opts).toEqual({ follow: true, lines: '7' });
  });

  it('treats negative numbers as arguments (vol -20 -35)', () => {
    expect(parseArgs(['-20', '-35', '-.5'], opts)).toEqual({ args: ['-20', '-35', '-.5'], opts: {} });
  });

  it('stops reading options after --', () => {
    expect(parseArgs(['--', '-f', '--lines'], opts)).toEqual({ args: ['-f', '--lines'], opts: {} });
  });

  it('rejects unknown or malformed options', () => {
    expect(() => parseArgs(['--nope'], opts)).toThrow('unknown option --nope');
    expect(() => parseArgs(['-x'], opts)).toThrow('unknown option -x');
    expect(() => parseArgs(['--lines'], opts)).toThrow('needs a value');
    expect(() => parseArgs(['--follow=1'], opts)).toThrow('takes no value');
  });
});

describe('prompt', () => {
  it('ends in # only with admin', () => {
    expect(promptFor('nimbi', 'home', session('observe'))).toBe('nimbi@home:~$ ');
    expect(promptFor('nimbi', 'home', session('observe', 'admin'))).toBe('nimbi@home:~# ');
  });
});

describe('CommandRegistry', () => {
  const make = () => {
    const reg = new CommandRegistry();
    reg.register({
      name: 'vol',
      usage: 'vol [quiet] [loud]',
      summary: 'set the loudness thresholds',
      permission: 'control',
      run: ({ args, out }) => out(`quiet=${args[0]} loud=${args[1]}`),
    });
    reg.register({ name: 'boom', summary: 'always fails', permission: 'observe', run: () => { throw new Error('it broke'); } });
    reg.register({ name: 'exit3', summary: 'exits with 3', permission: 'observe', run: () => 3 });
    return reg;
  };

  it('runs a command with its arguments', async () => {
    expect(await run(make(), 'vol -20 -35')).toEqual({ code: 0, out: ['quiet=-20 loud=-35'], err: [] });
  });

  it('uses shell exit codes', async () => {
    const reg = make();
    expect((await run(reg, 'nosuch')).code).toBe(127);
    expect((await run(reg, 'nosuch')).err).toEqual(['nimbi: nosuch: command not found']);
    expect((await run(reg, 'vol -20', session('observe'))).code).toBe(126);
    expect((await run(reg, 'vol -20', session('observe'))).err[0]).toContain('needs control');
    expect((await run(reg, 'vol --nope')).code).toBe(2);
    expect((await run(reg, 'say "open')).code).toBe(2);
    expect(await run(reg, 'boom')).toMatchObject({ code: 1, err: ['boom: it broke'] });
    expect((await run(reg, 'exit3')).code).toBe(3);
    expect((await run(reg, '')).code).toBe(0);
  });

  it('help lists only what the session may run; man and --help explain', async () => {
    const reg = make();
    const h = await run(reg, 'help', session('observe'));
    expect(h.out.some((l) => l.startsWith('vol'))).toBe(false);
    expect(h.out.some((l) => l.startsWith('man'))).toBe(true);
    const m = await run(reg, 'man vol');
    expect(m.out[0]).toBe('vol [quiet] [loud]');
    expect(m.out.join('\n')).toContain('needs permission: control');
    expect((await run(reg, 'vol --help')).out).toEqual(m.out);
    expect((await run(reg, 'man nosuch')).code).toBe(1);
  });

  it('refuses duplicate and badly named commands', () => {
    const reg = make();
    expect(() => reg.register({ name: 'vol', summary: '', permission: 'observe', run: () => {} }, 'x')).toThrow('already registered');
    expect(() => reg.register({ name: 'Vol', summary: '', permission: 'observe', run: () => {} })).toThrow('bad command name');
  });
});
