/**
 * Downloads speech recognition models.
 *   pnpm stt:models                      list the models and which are installed
 *   pnpm stt:models reazonspeech-k2-v2   install the named ones into data/models/ (several allowed)
 *   pnpm stt:models all                  install all of them (about 5 GB)
 */
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MODELS, modelDir } from './models.ts';

const args = process.argv.slice(2);
const installed = (name: string) => MODELS[name]!.files.every((f) => existsSync(join(modelDir(name), f)));

if (args.length === 0) {
  console.log('Models (✓ = installed):\n');
  for (const [name, m] of Object.entries(MODELS)) {
    console.log(`  ${installed(name) ? '✓' : ' '} ${name.padEnd(28)} ${String(m.sizeMB).padStart(5)} MB  ${m.kind === 'online' ? 'streaming    ' : 'per-utterance'}  ${m.label}`);
  }
  console.log('\nTo install: pnpm stt:models <name> [<name> ...]   (all for every model)');
  process.exit(0);
}

const names = args.includes('all') ? Object.keys(MODELS) : args;
const unknown = names.filter((n) => !MODELS[n]);
if (unknown.length) {
  console.log(`Not in the list: ${unknown.join(', ')}\nAvailable: ${Object.keys(MODELS).join(', ')}`);
  process.exit(1);
}

let failed = 0;
for (const name of names) {
  const m = MODELS[name]!;
  const dir = modelDir(name);
  console.log(`[${name}] ${m.label} (about ${m.sizeMB} MB) -> ${dir}`);
  for (const file of m.files) {
    const dest = join(dir, file);
    if (existsSync(dest) && statSync(dest).size > 0) {
      console.log(`  have  ${file}`);
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    const url = `https://huggingface.co/${m.repo}/resolve/main/${file}`;
    try {
      const res = await fetch(url);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length') ?? 0);
      let got = 0;
      let shown = -1;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, ctl) {
          got += chunk.byteLength;
          const pct = total ? Math.floor((got / total) * 10) : -1;
          if (pct !== shown && total > 20e6) {
            shown = pct;
            process.stdout.write(`\r  get   ${file} ${pct * 10}%`);
          }
          ctl.enqueue(chunk);
        },
      });
      // Download under another name and rename, so a stopped download is never taken for a finished file
      await pipeline(Readable.fromWeb(res.body.pipeThrough(counter) as any), createWriteStream(`${dest}.part`));
      renameSync(`${dest}.part`, dest);
      console.log(`\r  got   ${file} (${(got / 1e6).toFixed(1)} MB)   `);
    } catch (e) {
      failed++;
      console.log(`\r  failed ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
process.exit(failed ? 1 : 0);
