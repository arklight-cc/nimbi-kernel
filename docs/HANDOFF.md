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

## Next

Porting order is `docs/DESIGN.md` §9. Next is step 2: copy the drivers (stt, tts, llm, embed, audio-in, audio-out) from the old bot with their tests, renamed to `@arklight/nimbi-…`, removing private information while copying.

## Open

- License (not chosen yet; the owner decides before going public).
- npm org `@arklight` is free as of 2026-11-24 and not yet reserved.
- The GitHub org domain verification for arklight.cc is not done yet.
