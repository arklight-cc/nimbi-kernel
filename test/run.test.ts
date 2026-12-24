import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { loadCatalog, modulesFromConfig, resolvePackage, runHeadless } from '../src/index.ts';

/** A run folder with config/default.toml and a package beside it that offers two modules. */
function folder(toml: string) {
  const root = mkdtempSync(join(tmpdir(), 'run-'));
  const pkg = join(root, 'pkg');
  mkdirSync(pkg);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'pkg', type: 'module', exports: { '.': './index.mjs' } }));
  writeFileSync(
    join(pkg, 'index.mjs'),
    `const mod = (id, provides, wants, extra) => ({ id, provides, wants, async start(ctx) { extra?.(ctx); }, async stop() {} });
export const nimbiModules = {
  greeter: () => mod('greeter', ['greet'], [], (ctx) => {
    ctx.services.provide('greet', { hi: () => 'hi ' + (ctx.config?.who ?? 'nobody') });
    ctx.commands.register({ name: 'hello', summary: 'says hi', permission: 'talk', run: ({ out }) => out(ctx.services.get('greet').hi()) });
    ctx.log.info('greeter is up');
  }),
  listener: () => mod('listener', [], ['greet']),
};
`,
  );
  const run = join(root, 'run');
  mkdirSync(join(run, 'config'), { recursive: true });
  writeFileSync(join(run, 'config', 'default.toml'), toml);
  return { root, run, pkg };
}

describe('running headless', () => {
  it('finds a package by path from the config folder, and says when it cannot', async () => {
    const f = folder('');
    const o = { configDir: join(f.run, 'config'), runDir: f.run };
    expect(resolvePackage('../../pkg', o)).toBe(join(f.pkg, 'index.mjs'));
    expect(() => resolvePackage('../../nothing', o)).toThrow(/not found/);
    expect(() => resolvePackage('@arklight/not-installed', o)).toThrow(/not installed/);
    // in development a package is a folder beside the kernel, named without its scope; a subpath from its exports
    const side = join(f.root, 'side');
    mkdirSync(join(side, 'nimbi-thing'), { recursive: true });
    writeFileSync(join(side, 'nimbi-thing', 'package.json'), JSON.stringify({ name: '@arklight/nimbi-thing', exports: { '.': './a.mjs', './kernel': './k.mjs' } }));
    const b = { ...o, beside: side };
    expect(resolvePackage('@arklight/nimbi-thing', b)).toBe(join(side, 'nimbi-thing', 'a.mjs'));
    expect(resolvePackage('@arklight/nimbi-thing/kernel', b)).toBe(join(side, 'nimbi-thing', 'k.mjs'));
    expect(() => resolvePackage('@arklight/nimbi-thing/nope', b)).toThrow(/no entry point/);
    expect(Object.keys(await loadCatalog(['../../pkg'], o)).sort()).toEqual(['greeter', 'listener']);
    await expect(loadCatalog(['../../pkg', '../../pkg'], o)).rejects.toThrow(/offered by both/);
  });

  it('loads every module the packages offer, or only the ones named', async () => {
    const f = folder('');
    const o = { configDir: join(f.run, 'config'), runDir: f.run };
    expect((await modulesFromConfig({ kernel: { packages: ['../../pkg'] } }, o)).map((m) => m.id)).toEqual(['greeter', 'listener']);
    expect((await modulesFromConfig({ kernel: { packages: ['../../pkg'], modules: ['greeter'] } }, o)).map((m) => m.id)).toEqual(['greeter']);
    await expect(modulesFromConfig({ kernel: { packages: ['../../pkg'], modules: ['nope'] } }, o)).rejects.toThrow(/unknown module/);
  });

  it('starts them, runs typed lines as commands, and stops at the end of input', async () => {
    const f = folder('[kernel]\nname = "trial"\npackages = ["../../pkg"]\n\n[greeter]\nwho = "you"\n');
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString()));
    const done = runHeadless({ runDir: f.run, input, output });
    input.end('hello\n\nstatus\nnope\n');
    await done;
    expect(text).toContain('greeter is up');
    expect(text).toContain('nimbi@trial:~ ready');
    expect(text).toContain('nimbi@trial:~# '); // the terminal holds admin
    expect(text).toContain('hi you');
    expect(text).toMatch(/running\s+greeter {2}\(greet\)/);
    expect(text).toMatch(/nope: command not found/);
    expect(text.trimEnd().endsWith('stopped')).toBe(true);
  });

  it('stops at exit, and lines after it do not run', async () => {
    const f = folder('[kernel]\npackages = ["../../pkg"]\n');
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString()));
    const done = runHeadless({ runDir: f.run, input, output });
    input.write('exit\nhello\n');
    await done;
    expect(text).not.toContain('hi nobody');
  });

  it('restart with a mistake in the config: says what, and she goes on running', async () => {
    const f = folder('[kernel]\npackages = ["../../pkg"]\n\n[greeter]\nwho = "you"\n');
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (b) => (text += b));
    const run = runHeadless({ runDir: f.run, input, output });
    const until = async (re: RegExp) => {
      for (let i = 0; i < 500 && !re.test(text); i++) await new Promise((r) => setTimeout(r, 10));
      expect(text).toMatch(re);
    };
    await until(/ready: type help/);
    writeFileSync(join(f.run, 'config', 'local.toml'), '[greeter]\nwho = me\n');
    input.write('restart\n');
    await until(/not restarted, she goes on as she is/);
    text = '';
    input.write('config get greeter\n');
    await until(/greeter\.who = "you"/);
    expect(text).not.toMatch(/stopped/);
    writeFileSync(join(f.run, 'config', 'local.toml'), '[greeter]\nwho = "me"\n');
    input.write('restart\n');
    await until(/restarted/);
    text = '';
    input.write('config get greeter\n');
    await until(/greeter\.who = "me"/);
    input.write('exit\n');
    await run;
  });

  it('config get shows the config with secrets hidden; restart reads it again; shutdown stops', async () => {
    const f = folder('[kernel]\npackages = ["../../pkg"]\n\n[greeter]\nwho = "you"\napiKey = "abc"\n');
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString()));
    const done = runHeadless({ runDir: f.run, input, output });
    input.write('config get greeter\n');
    while (!text.includes('greeter.who')) await new Promise((r) => setImmediate(r));
    writeFileSync(join(f.run, 'config', 'local.toml'), '[greeter]\nwho = "me"\n');
    input.write('restart\nhello\nshutdown\nhello\n');
    await done;
    expect(text).toContain('greeter.who = "you"');
    expect(text).toContain('greeter.apiKey = (hidden)');
    expect(text).not.toContain('abc');
    expect(text).toContain('restarted');
    expect(text).toContain('hi me');
    expect(text.match(/hi me/g)).toHaveLength(1); // nothing after shutdown
    expect(text.trimEnd().endsWith('stopped')).toBe(true);
  });
});
