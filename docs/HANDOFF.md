# Handoff (where things are)

## What this is

nimbi-kernel: the kernel and drivers of nimbi, a base for AI characters (design: `docs/DESIGN.md`). The distribution with the character and GUI is `arklight-cc/nimbi-desktop`. Both repositories are private for now.

## Project rules

- Never commit or display secrets or the owner's private information (`docs/DESIGN.md` §1.2). The pre-commit check must stay on.
- English for code, comments, docs and prompts (§1.3).
- TypeScript only, Windows first, Linux in CI. No fixed waits in tests.
- Decide by measurement. Eval data is written from scratch, not stitched from other eval files.
- Do not add features nobody asked for.
- Personality lives in the persona text, never in code.
- Trial runs of the bot use a separate folder and do not join voice. Voice tests only after asking the owner.

## Current state

- 2026-11-24: design agreed (`docs/DESIGN.md`). Skeleton: pnpm workspace, TypeScript, Vitest, GitHub Actions (Windows, Linux), the private-information pre-commit check with tests.
- 2026-11-24: ported `audio-in` (utterance segmenter) and `audio-out` (mixer, Opus send stream) with their tests, comments in English.
- 2026-11-24: `kernel` has its first piece: config loading (`config/default.toml` + `config/local.toml`, unvalidated) and `parseSection` so each module validates its own section. Ported `llm` (OpenAI-compatible streaming and JSON, presets, thinking switch, fallback) with its tests and `pnpm llm:check`.
  - Changes from the old bot: the `[llm]` section no longer holds `historyChars`/`historyDropChars` (they are dialogue settings and move to nimbi-desktop). The JSON instruction added in prompt mode is now English; check it during the parity run (§9 step 6).

## Next

Porting order is `docs/DESIGN.md` §9, step 2 (drivers). Done: audio-in, audio-out, llm, tts (VOICEVOX-compatible engines, jitter, adapters; its `tts:check` CLI is not ported yet because its sample sentences are language-specific). stt (sherpa-onnx models in a worker thread, OpenAI-compatible transcription, `pnpm stt:models`; real models load and run, checked 2026-11-24 with the old bot's downloaded models linked into the gitignored `data/models`). Left: embed.
  - stt changes from the old bot: `language` defaults to empty (the model decides) instead of "ja", and SenseVoice takes the configured language (`auto` when empty) instead of hard-coded Japanese. The Japanese setup must set `language = "ja"` on its SenseVoice provider. `tidyJa` is now `tidyCjk`, `normalizeJa` is `normalizeForScore`. The `stt:bench` tool is not ported (it uses Japanese stop words and recordings; it belongs with the language pack). No English models yet (step 7). Copy with their tests, renamed to `@arklight/nimbi-…`, each module with its own config schema, removing private information while copying.

## Open

- License (not chosen yet; the owner decides before going public).
- npm org `@arklight` is free as of 2026-11-24 and not yet reserved.
- The GitHub org domain verification for arklight.cc is not done yet.
