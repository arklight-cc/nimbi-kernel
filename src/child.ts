/**
 * Child processes and worker threads that run a module's TypeScript file (the embedding process, end-of-turn
 * detection, speech recognition) load tsx. It is found from the kernel, not from the folder the core was
 * started in: `nimbi run` starts in any folder, which has no tsx of its own.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

/** execArgv for fork() or new Worker() of a .ts file. */
export function tsxExecArgv(): string[] {
  return ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href];
}
