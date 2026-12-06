#!/usr/bin/env node
// nimbi run [<character>] | list | new | add (src/cli.ts): starts the core headless, or manages the character list.
// The packages are TypeScript sources, so tsx is registered first.
import { register } from 'tsx/esm/api';

register();
const { main } = await import('../src/cli.ts');
// exit once done: a module that failed to start may leave a handle open
process.exit(await main(process.argv.slice(2)));
