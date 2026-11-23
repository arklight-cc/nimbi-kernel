# Handoff (where things are)

## What this is

nimbi, a base for AI characters (design: `docs/DESIGN.md`). This handoff covers the whole project. `nimbi-kernel` holds the kernel; each module is its own repository (`nimbi-stt`, `nimbi-tts`, `nimbi-llm`, `nimbi-embed`, `nimbi-audio-in`, `nimbi-audio-out`, `nimbi-discord`, §6), side by side in one folder. The distribution with the character and GUI is `nimbi-desktop`. All repositories are in `arklight-cc` and private for now.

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
- 2026-11-24: **porting step 2 (drivers) is done.** Each package has its own config schema, English comments and messages, and the old tests translated.
  - kernel: only config loading so far (`config/default.toml` + `config/local.toml`, unvalidated) and `parseSection` so each module validates its own section.
  - `audio-in` (utterance segmenter), `audio-out` (mixer, Opus send stream).
  - `llm`: OpenAI-compatible streaming and JSON, presets, thinking switch, fallback, `pnpm llm:check`.
  - `tts`: VOICEVOX-compatible engines (AivisSpeech, VOICEVOX), jitter, adapters.
  - `stt`: sherpa-onnx models in a worker thread, OpenAI-compatible transcription, `pnpm stt:models`.
  - `embed`: embeddings in a child process, GPU/CPU choice by measurement, `pnpm embed:setup`.
  - Real models (SenseVoice, Parakeet, bge-m3) load and run here, checked with the old bot's downloaded models linked into the gitignored `data/models`.

- 2026-11-24: **porting step 3 (the kernel) is done.** `packages/kernel`:
  - `Kernel`: orders modules by `provides`/`needs`, gives each its config section (`configSection`), a data folder, a scoped bus, services and commands; stops in reverse order and removes what each module registered. A failed start stops the started ones.
  - `EventBus` (listener errors go to the log, never to the emitter), `ServiceRegistry`, `LogHub` (recent records, subscribers).
  - Commands: shell-like words and quotes, long/short options, negative numbers stay arguments, exit codes 0/1/2/126/127, permission check per command, `help`, `man`, `--help`, `status`, `logs [-n] [-f]`, and the prompt (`nimbi@<core>:~$`, `#` with admin).
  - `[kernel]` config: `name` (core name in the prompt, default `nimbi`) and `modules`.
  - Not yet: the window and permissions per connection (step 8), `restart`/`shutdown` (need the distribution's supervisor).
- 2026-11-24: **split into one repository per module** (§6), so a module can be forked alone. Sources copied from nimbi-kernel 3b8c559 without their history.
  - The kernel is a single package at the root of `nimbi-kernel` (version 0.1.0). It exports `z` (zod); modules use it so there is one copy.
  - Modules use the kernel through `link:../nimbi-kernel`. Module CI checks out the kernel with the org secret `NIMBI_READ_TOKEN`; **not set yet, so module CI fails until it is** (see Open).
  - `audio-in`: the segmenter now takes 16 kHz mono (`push(mono, now)`); the Discord conversion moved to `nimbi-discord`.
  - `audio-out`: only the mixer; the Opus send stream moved to `nimbi-discord` and takes any `FrameSource`.
  - `embed`: no longer depends on tts. `pnpm embed:setup` measures search time only; measuring the delay to speech synthesis too (pass `tts` to `chooseDevice`) moves to nimbi-desktop.
  - Each repository has its own private-information check, local `.private-words` and gitignored `data/` (stt and embed link the old bot's downloaded models into `data/models`).

### Changes from the old bot to check in the parity run (§9 step 6)

- `[llm]` no longer holds `historyChars`/`historyDropChars` (dialogue settings; they move to nimbi-desktop).
- The JSON instruction added in prompt mode is English now.
- `stt` `language` defaults to empty (the model decides) instead of "ja", and SenseVoice takes the configured language (`auto` when empty) instead of hard-coded Japanese. The Japanese setup must set `language = "ja"` on its SenseVoice provider.
- Memory embedding settings moved from `[memory.embed]` to `[embed]`. `loadEmbedder` takes the measuring texts (pass Japanese ones for a Japanese setup; synthesis time depends on the language). The Qwen3 embedding instruction is English now (bge-m3, the chosen model, has no prefix, so stored vectors are unaffected).
- Renamed: `tidyJa` -> `tidyCjk`, `normalizeJa` -> `normalizeForScore`.
- `embed:setup` no longer measures the delay to speech synthesis (moves to nimbi-desktop).
- Not ported (they belong with the language pack or the character): `tts:check` (Japanese sample sentences), `stt:bench` (Japanese stop words and recordings), `embed:bench` and its recall scoring (memory eval data).

## Next

Porting order is `docs/DESIGN.md` §9. Next is step 4: the Discord module (`voice`, `text`) in `nimbi-discord`, and Smart Turn (`turn`) in a new `nimbi-turn`.

## Open

- **Module CI needs the org secret `NIMBI_READ_TOKEN`**: a read-only token for the arklight-cc nimbi repositories (fine-grained, Contents: read). The owner creates it and sets it on GitHub; never paste it into chat.
- License (not chosen yet; the owner decides before going public).
- npm org `@arklight` is free as of 2026-11-24 and not yet reserved.
- The GitHub org domain verification for arklight.cc is not done yet.
- No English speech recognition models yet (step 7).
- English speech synthesis (step 7): AivisSpeech and VOICEVOX read Japanese only. Candidates: Kokoro through sherpa-onnx (already used by nimbi-stt, local), Piper, or an OpenAI-compatible speech API. Choose by measuring speed and listening; ask the owner before downloading models.
