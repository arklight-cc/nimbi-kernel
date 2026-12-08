/**
 * Where downloaded models are kept (2026-12-09, the owner: a model is fetched only when the same one is not there
 * already). One folder for every character: the nimbi home's models/ (NIMBI_MODELS), set by `nimbi run`. A module
 * keeps its models under modelsDir() and fetches only what is missing there. Without NIMBI_MODELS (a module run
 * on its own) it is data/models in the current folder, as before.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const MODELS_ENV = 'NIMBI_MODELS';

export function modelsDir(...parts: string[]): string {
  const root = process.env[MODELS_ENV];
  return join(root ? resolve(root) : join('data', 'models'), ...parts);
}

/**
 * Moves the models a character fetched into its own data/models (before the shared folder) into the shared folder.
 * What the shared folder already has stays where it is and is returned: the same model twice, the copy not used.
 */
export function shareModels(from: string, to: string): { moved: string[]; twice: string[] } {
  const moved: string[] = [];
  const twice: string[] = [];
  const walk = (a: string, b: string, rel: string) => {
    for (const name of readdirSync(a)) {
      const src = join(a, name);
      const dst = join(b, name);
      const r = rel ? `${rel}/${name}` : name;
      if (!existsSync(dst)) {
        try {
          renameSync(src, dst);
          moved.push(r);
        } catch {
          twice.push(r); // in use or on another drive: left where it is
        }
      } else if (statSync(src).isDirectory() && statSync(dst).isDirectory()) walk(src, dst, r);
      else twice.push(r);
    }
    try {
      rmdirSync(a); // only when empty
    } catch {
      /* something is left in it */
    }
  };
  if (!existsSync(from) || resolve(from) === resolve(to)) return { moved, twice };
  if (!existsSync(to)) {
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    return { moved: ['(all)'], twice };
  }
  walk(from, to, '');
  return { moved, twice };
}
