/**
 * The command line: `nimbi run [--config <dir>] [--data <dir>]` starts the core headless in the current folder
 * (docs/DESIGN.md §2.1). The GUI is not needed for this.
 */
import { runHeadless } from './run.ts';

const USAGE = 'usage: nimbi run [--config <dir>] [--data <dir>]  (default: ./config and ./data)';

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd !== 'run') {
    console.error(USAGE);
    return cmd === undefined || cmd === 'help' || cmd === '--help' ? 0 : 2;
  }
  const opts: { config?: string; data?: string } = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const m = /^--(config|data)(?:=(.*))?$/.exec(a);
    const value = m ? (m[2] ?? rest[++i]) : undefined;
    if (!m || value === undefined) {
      console.error(`unknown or incomplete option "${a}"\n${USAGE}`);
      return 2;
    }
    opts[m[1] as 'config' | 'data'] = value;
  }
  try {
    await runHeadless({ runDir: process.cwd(), configDir: opts.config, dataDir: opts.data });
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
