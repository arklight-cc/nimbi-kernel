#!/usr/bin/env node
// nimbi run [--config <dir>] [--data <dir>]: starts the core headless from the current folder.
// The packages are TypeScript sources, so tsx is registered first.
import { register } from 'tsx/esm/api';

register();
const { main } = await import('../src/cli.ts');
// exit once done: a module that failed to start may leave a handle open
process.exit(await main(process.argv.slice(2)));
