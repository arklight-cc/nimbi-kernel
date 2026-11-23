/**
 * Measures again whether the memory search model runs on the GPU or the CPU, and saves the choice.
 *   pnpm embed:setup
 * Normally this is measured automatically on first load; use this after changing the GPU and similar.
 * With AivisSpeech (or another tts.active engine) running, the delay to speech synthesis is compared too.
 */
import { existsSync } from 'node:fs';
import { loadConfigFiles, parseSection } from '@arklight/nimbi-kernel';
import { ttsConfigSchema, TtsRegistry } from '@arklight/nimbi-tts';
import { embedConfigSchema } from './config.ts';
import { chooseDevice } from './setup.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const raw = loadConfigFiles();
const s = parseSection(embedConfigSchema, raw.embed, 'embed');
console.log(`model: ${s.model} (${s.threads} cores on the CPU)`);
if (s.device !== 'auto') console.log(`note: the config says device = "${s.device}", so the measurement is not used (set "auto" to use it)`);
const ttsCfg = parseSection(ttsConfigSchema, raw.tts, 'tts');
const tts = ttsCfg.active ? new TtsRegistry(ttsCfg).active() : undefined;
await chooseDevice(s.model, { threads: s.threads, choicePath: s.choicePath, tts, log: console.log });
