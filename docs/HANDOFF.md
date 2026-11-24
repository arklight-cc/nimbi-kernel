# Handoff (where things are)

## What this is

nimbi, a base for AI characters (design: `docs/DESIGN.md`). This handoff covers the whole project. `nimbi-kernel` holds the kernel; each module is its own repository (`nimbi-stt`, `nimbi-tts`, `nimbi-llm`, `nimbi-embed`, `nimbi-audio-in`, `nimbi-audio-out`, `nimbi-discord`, `nimbi-turn`, §6), side by side in one folder. The distribution with the character and GUI is `nimbi-desktop`. All repositories are in `arklight-cc` and private for now.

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
  - Modules use the kernel through `link:../nimbi-kernel`. Module CI checks out the kernel with the repository secret `NIMBI_READ_TOKEN` (read-only, `nimbi-kernel` only), set by the owner on each module repository that uses the kernel. A new module that uses the kernel needs the same secret.
  - `audio-in`: the segmenter now takes 16 kHz mono (`push(mono, now)`); the Discord conversion moved to `nimbi-discord`.
  - `audio-out`: only the mixer; the Opus send stream moved to `nimbi-discord` and takes any `FrameSource`.
  - `embed`: no longer depends on tts. `pnpm embed:setup` measures search time only; measuring the delay to speech synthesis too (pass `tts` to `chooseDevice`) moves to nimbi-desktop.
  - Each repository has its own private-information check, local `.private-words` and gitignored `data/` (stt and embed link the old bot's downloaded models into `data/models`).

- 2026-11-24: **porting step 4 (Discord and Smart Turn) is written; Discord is not yet tried against Discord itself.**
  - Kernel 0.2.0: the standard service shapes in `src/contracts.ts` (`voice`, `text`, `turn`, and the `FrameSource` that voice plays), their events (`voice.audio`, `voice.joined`, `voice.left`, `voice.moved`, `voice.owner`, `text.message`, `text.typing`), the `kernel.started` event, and `list`/`exec` for modules that front commands.
  - `nimbi-turn`: Smart Turn v3.2 in a child process as the `turn` service. Without the model it provides nothing and logs where to get it. The real model runs in the tests here.
  - `nimbi-discord`: `voice` and `text` services. Login (falls back without the Message Content intent), join and rejoin with backoff, the owner's voice as 16 kHz mono events (the receive stream is reopened when a bad packet closes it), one Opus stream played all the time from the given `FrameSource`, owner-only messages and typing, DMs and channels, reactions to recent messages, moved/removed detection, slash commands made from the kernel's commands. The libraries load (opusscript, @noble/ciphers, DAVE via @snazzah/davey); only the parts without a network are tested.
  - A real run needs the bot token, so it waits for the owner (the old bot uses the same bot; running both at once would double-receive).
- 2026-11-24: **every service shape is in the kernel** (0.3.0: `stt`, `tts`, `llm`, `embed` added). The modules' own types are now the kernel's (`TtsProvider` = `TtsService`, `LlmProvider`, request and result types re-exported). Modules gained `wants` (used when present, no warning when missing).
  - Each of stt, tts, llm and embed has a kernel module (`SttModule`, `TtsModule`, `LlmModule`, `EmbedModule`). As in the old bot, a part that cannot load is logged and left out instead of stopping startup: stt and tts provide nothing, llm reports unconfigured roles, embed loads in the background (embed() waits; a failure is its error).
  - `EmbedModule` wants `tts` so the first GPU/CPU measurement includes the delay to speech synthesis, as before. It measures with the English sample texts; a Japanese setup's own texts come with the language pack.

- 2026-11-24 (decided with the owner): the character is `nimbi-brain` (dialogue, mood, initiative, barge-in, presence, memory with storage, closeness, diary), not desktop modules and not one repository per behaviour (they are tightly bound). Agreements between brain modules stay inside the brain, not in the kernel. Every LLM instruction moves from code into the persona, which also lists the allowed header values (moods, moves). Language packs keep only word material. Desktop holds no behaviour.

- 2026-11-24: **step 5 started: `nimbi-brain`.** The persona loader (`persona.toml` + instruction `.md` files; header words, phrase habits, note templates) and the language pack loader (`lang.toml`: sentence marks, speakable rules) are strict (a misplaced TOML key is an error). Ported with the persona and pack as inputs: the reply header reader, sentence splitting, `speakable`, the repeated-phrase note, cutting after N sentences. Tests use Japanese fixtures written for them.

- 2026-11-24: **the dialogue is in the brain**, with the Japanese persona (`nimbi-persona-default/ja`) and language pack (`nimbi-lang-ja`) as data repositories (private, no CI yet; the pre-commit check is on).
  - The persona texts were generated from the old bot's code, not retyped. A comparison script fed the old and new code the same inputs (prompt in all 32 setting combinations, traits, header words, sentence splitting at several chunk sizes, speakable, sentence limits, time words, dates, repeated phrases, and whole conversations with notes, other speakers, memory, cut-offs, silence, speaking first and warm-up): 359 checks, 0 differences.
  - Persona `.md` texts are read with CRLF turned into LF, so a Windows checkout gives the same text.
  - Changed on purpose (asked by the owner, 2026-11-24): the persona no longer says she talks "on Discord" or that it is "a call at home, among family only", and the trait line about the person running her (liking them but teasing them as a sloppy developer) is removed: how she treats someone comes from closeness (the relationship stages ported with memory), not from a fixed line. The comparison script undoes exactly these two changes before comparing and still finds 0 differences.

- 2026-11-24: **mood is in the brain.** `PersonaModule` (`[persona]`: dir, langDir, name, userName, extraPrompt; refuses a persona and pack in different languages) provides `persona`; `MoodModule` provides `mood`, follows `brain.feeling` events and emits `brain.mood`; `mood [0-1]` command. Baseline, pull and the shift per feeling are in the persona (`[mood]`). The brain's own events and services are declared in `src/events.ts`. Mood matches the old formula (comparison now 376 checks, 0 differences).

- 2026-11-24 (decided with the owner): **ears, mouth and head.** Hearing and speaking are mechanics and live in the audio modules; what to do about it is the brain's. Kernel 0.4.0 has their shapes (`hearing`, `speech`, `hear.*` events).
  - `nimbi-audio-in` is the `hearing` module (`[hearing]`, `vol` command): utterances from `voice.audio`, the quick transcript at the end and the accurate one on request, the early transcript at a short pause, end-of-turn detection with its hit count, and quick transcripts while watched. It judges nothing about meaning.
  - `nimbi-audio-out` is the `speech` module: a take per reply, sentences synthesized two at a time and played in order, held until released (an early reply, or one waiting while the owner talks), pauses before sentences, ducking and stopping; the mixer is what `voice` plays.
  - `nimbi-tts`: the conversation voice applies the speaking pace (`speed`, `speedByLength`) before the jitter, as the old bot's synth did.
  - `nimbi-brain` `TalkModule` (`[talk]` with `[talk.bargein]`; `talk` service; `chat`, `stop`, `forget` commands; `brain.heard` and `brain.said` events): the old listen and talk flow and the barge-in judge. Stop words, backchannels, fillers and laughter come from the language pack (`[heard]`), the delivery per move and the laughter texts from the persona (`[delivery]`, `dialogue.laughed`, `dialogue.laughing`). Other modules add to what goes with a reply through `talk.addContext` (memory will).
  - Compared with the old code on the same inputs (stop words, backchannels and laughter over about 100 texts, the judge over timelines at four moods, delivery styles, pauses, and the Talker over 11 scenarios with cut-offs, merging, early replies used and missed, waiting while the owner talks, errors, silence and speaking first): 1142 checks, 0 differences. The dialogue comparison still gives 376, 0.
  - `nimbi-audio-in` and `nimbi-audio-out` now use the kernel; the owner set `NIMBI_READ_TOKEN` on both and their CI passes.

- 2026-11-24: **speaking first in a call is in the brain** (`InitiativeModule`, `[initiative]`). After each reply a timer by the header's wait; then a judge (the persona's `speak-judge.md`) scores the moment and the score is the chance; not now means looking again when the silence has doubled. No chasing after an unanswered first line (and longer waits), a minimum gap, nothing after the owner's goodbye, in an empty call or while they type, and the "thin answers" note. How she speaks first (the weighted styles) and the judge's texts are in the persona (`[initiative]`); goodbyes and set phrases in the language pack (`[phrases]`). The talk service gained `addProactiveContext` and `lines`; `brain.heard` says whether it came by voice or text. Compared with the old code (styles, goodbyes, content after set phrases, the judge's request and score): the talk comparison is now 1421 checks, 0 differences.
  - Since then: speaking first by DM, greeting on join and topic candidates are ported (below).

- 2026-11-24: **presence is in the brain** (`PresenceModule`, `[presence]`; `presence` service with `joinOwner` and `leave`; `join`, `leave`, `greet`, `end` commands; `brain.call-ended` event for memory). Called in (`stay = "called"`), she joins the owner's call, says a word, follows them to another call, and joins again after a restart only if she was in that call (a marker in her data folder). Staying (`stay = "always"`), she joins `voiceChannelId` at start. She greets the owner joining her call (at once or after a while; not if they speak first). After a possible goodbye the reply is told for two turns to write bye if it is one (the note is in the persona, `[presence] byeNote`); a bye makes her leave 1.5 s later. The owner gone for `endCallAfterLeaveSeconds` ends the call (and she leaves when called in). Removed by someone: cleaned up and the call ends. Compared with the old code (goodbye note, goodbye count): the talk comparison is 1437 checks, 0 differences.
  - Invitations by text (the `join` in a DM reply's header) come with the text conversation, which calls `presence.joinOwner`.

- 2026-11-24: **talking in text is in the brain** (`TextTalkModule`, `[text]`). DMs always, a channel after a mention and then for `channelWindowMinutes`; answered aloud when the owner is in her call. A person's pace: a moment to read (the reply is made meanwhile), "typing..." for as long as typing takes, then send; a message while she types is answered together with the one before. Emoji reactions from the header. A possible invitation adds a note (the owner in a call or not); `join` in the header makes her join through `presence.joinOwner`. One more message when the owner stops answering: after the header's wait (never sooner than 1.5 times their usual answer time), the judge (`follow-judge.md`) times a per-stage factor is the chance; then she waits for them. All texts are in the persona (`[text]`, `follow-judge.md`, generated from the old code), the invitation words in the language pack (`[phrases] callRequest`). Voice and text share one conversation (`talk.dialogue`); `brain.said` says which. Compared with the old code (texts, invitation words, reading and typing times, the follow judge): the talk comparison is 1560 checks, 0 differences.
  - The closeness stage is "friends" until closeness comes with memory.

- 2026-11-24: **memory, part 1 and 2: the log and extraction** (`MemoryModule`, `[memory]`; `memory` service).
  - Every line, hers and the owner's, aloud and in text, goes into `log.db` in the module's data folder. A reply points back to the first thing it answered.
  - `memory.db` sits next to it. Both have the old bot's tables (compared table by table, row by row: 29 checks, 0 differences), so the old files open as they are.
  - Extraction runs when a conversation ends (quiet for `sessionGapMinutes`, or `brain.call-ended`), when `extractChars` pile up, and every minute.
  - The instructions are the persona's (`extract.md`, `extract-feeling.md`, `extract-others.md`, `[memory]`). The word lists that check the model's output are the language pack's (`[memory]`, `date.day`).
  - Compared with the old code (requests, checks, a whole run with asking again and holding back the last topic): 289 checks, 0 differences.
  - The organizing, diary and closeness instructions are already in the persona, written out from the old code.
- 2026-11-24: **memory, part 3: organizing and recall** (`RecallModule`, a module of its own: it needs the talk, which wants memory).
  - After extraction, events get vectors (`embed`), then are sorted into stories and kinds and merged per kind (`same-story.md`, `pick-kind.md`, `assign.md`, `merge.md`, `[memory.organize]`).
  - Before a reply and before speaking first, long-term memory is searched (meaning, dates, activities, words; the search words and periods are the language pack's) and the mid-term (this call's events whose lines fell out of the conversation) goes with it. The mid-term's overflow past `midChars` goes into long-term memory. Texts: `[memory.recall]`.
  - The embedding model's name now carries its weights (`bge-m3@q8`), as the old bot's vectors did (kernel contract note, nimbi-embed).
  - Compared with the old code (search words, periods, ranking, verdicts, every block, a whole organizing run one at a time and in batches): 365 checks, 0 differences.
  - Left out (only the old measuring tools used them): the other recall styles (byActor, newerWins, todayNote, no "none" rule), capped merging, re-merging lost details, and organizing only what left the window (`release`). Port them with the measuring tools if needed.
- 2026-11-24: **memory, part 4: the diary, closeness, her opinions, topic candidates.** Diary and closeness run after each call (`[memory] closeness`, was `relation`); stages and texts are the persona's (`[memory.diary]`, `[memory.closeness]`, `[memory.self]`, `[memory.topics]`). The text follow-up now uses the real closeness stage. Topics come through initiative (speaking first, greetings half the time, thin answers). Compared with the old code: 486 checks, 0 differences; all earlier comparisons still 0.
  - Done as decided: the partner line left `prompt.md` and is the second line of the closeness block (the dialogue comparison takes it out of the old side).
- 2026-11-24 (decided with the owner): **the GUI comes last; running headless needs only the kernel.** `nimbi run [--config <dir>] [--data <dir>]` (`bin/nimbi.mjs`, registers tsx) starts the core in the current folder: `.env` there (secrets, never printed), `config/default.toml` + `local.toml`, data in `data/<module id>`. `[kernel] packages` names the module packages (names from the run folder, or paths from the config folder); each package exports `nimbiModules` (name -> a function making the module): audio-in, audio-out, discord, embed, llm, stt, tts, turn and brain (its nine modules) now do. `[kernel] modules` picks some; empty is all. The log goes to the terminal; typed lines run as commands with every permission (so the prompt ends in `#`); Tab completes command names, the arrows recall history; Ctrl+C stops the running command, or everything when none runs; `exit` or the end of input stops. Tried in a folder of its own with the persona and mood modules (no Discord, no voice).
- 2026-11-24: **step 5 left-overs, part 2: the hand tools as commands.** `log [list | <n> | <id>]` (was `log:show`), `memory show [-n <events>]`, `memory extract [--dry]`, `memory organize` (were `memory:show`, `memory:extract`, `memory:organize`). They run inside the core on the open databases, and share a lock with the background extraction. Unlike the old tool, extracting by hand now writes her feelings and other speakers' names as the background does. The old `pnpm chat` is `nimbi run` with the brain's text modules and `chat`.
- 2026-11-24: **step 5 left-overs, part 1.** Other speakers' names and the `claude` command (marked `［Claude］` for the reply, kept as `claude` in the log and closeness); the warm-up at start (one token with the real persona, one sentence of speech); the commands `voice`, `jitter`, `say`, `tone`, `move`, `talk`, `dm`; and in `nimbi run`: `restart` (reads the config again), `shutdown`, `config get [<path>]` (secrets hidden). All comparisons with the old code still 0 differences.
- 2026-11-24: **speaking first by DM is in the brain** (`DmModule`, `[dm]`, was `[proactive.dm]`). Code alone decides, every `checkMinutes` (first two minutes after start): a reason (days without talking per stage, or a story going on), within the day's limit, outside quiet hours, not while the owner is in a call, no chasing (the wait doubles per unanswered one, two stop it); then `chance`. Only then the reply model writes it (`proactive: 'dm'`) with the reason and a way to begin picked by code, the diary, closeness and two topic candidates; it may choose not to (then six hours without asking). Typed, sent, kept in the log and the conversation. What was sent is `dm-state.json` in the module's data folder. `dmcheck [--try]` checks now (`--try` writes one against the rules and only logs it). Texts are the persona's `[dm]`, generated from the old code. Compared with the old code (the decision over stages, hours, last talk, calls, topics and states; ignored counting, recording, quiet hours, the notes): 21621 checks, 0 differences.

### Changes from the old bot to check in the parity run (§9 step 6)

- `[llm]` no longer holds `historyChars`/`historyDropChars` (dialogue settings; they are `[talk]`).
- The JSON instruction added in prompt mode is English now.
- `stt` `language` defaults to empty (the model decides) instead of "ja", and SenseVoice takes the configured language (`auto` when empty) instead of hard-coded Japanese. The Japanese setup must set `language = "ja"` on its SenseVoice provider.
- Memory embedding settings moved from `[memory.embed]` to `[embed]`. `loadEmbedder` takes the measuring texts (pass Japanese ones for a Japanese setup; synthesis time depends on the language). The Qwen3 embedding instruction is English now (bge-m3, the chosen model, has no prefix, so stored vectors are unaffected).
- Renamed: `tidyJa` -> `tidyCjk`, `normalizeJa` -> `normalizeForScore`.
- Persona (Japanese): the three changes above were made on purpose; everything else in the prompt is the old text.
- `mood` command: messages are English; how many seconds until she stops is shown when the voice conversation runs.
- `[bargein]` is split: the hearing parts (`endSilenceMs`, `earlyReplyMs`, `turnDetect`, `turnThreshold`, `turnHoldMs`, `minVolumeDb`, `quietMinDb`, `quietSustainMs`, `partialEveryMs`, `partialUntilMs`) are `[hearing]`, with `partialFromMs` (the old `minStopWordMs` also decided when quick transcripts start); the rest is `[talk.bargein]`. `persona.pauseMs`, `through`, `maxOutputTokens`, `minSentenceChars`, `splitFirstClause`, `minClauseChars`, `maxSentences` are `[talk]`, as are `historyChars`/`historyDropChars`. `fallbackLine` is in the persona. The move styles (`MOVE_STYLES`) are the persona's `[delivery]`.
- Voice logs are English.
- `vol`: English; shows the loudness of the last utterance whatever it was, and no longer counts the short sounds it dropped.
- The note that the owner laughed while saying something now goes with every reply; the old bot added it only when memory recall was on.
- Presence settings moved: `discord.stay` and `discord.voiceChannelId` (already the character's) are `[presence]`, as are `greetOnJoin`, `greetNowChance`, `greetDelaySec` (were `[proactive]`) and `endCallAfterLeaveSeconds` (was `[memory]`). Rejoining after a restart needs only the marker (the old bot also needed an open conversation-log session; the log comes with memory). `end` forgets the conversation even when no session was open.
- `[discord] channelWindowMinutes` and the follow-up settings (`[proactive.dm] follow*`) are `[text]`; the rest of `[proactive.dm]` is `[dm]`.
- DM: the state file `dm-state.json` is in the DM module's data folder (was next to the memory file); the reasons it logs are English; `dmcheck try` is `dmcheck --try`. `dm <text>` (a made-up DM from the owner) answers in the log as before.
- Commands now live where their parts are: `voice` and `jitter` in nimbi-tts, `say` and `tone` in nimbi-audio-out, `move`, `talk`, `claude`, `chat` in the brain's talk, `dm` in its text talk, `dmcheck` in its DM module. `jitter <level>` only switches the amount now; compare by ear with `say -n 3 <text>` (the old jitter said a fixed sentence three times). `say` reports synthesis and sound times, no longer the style values. `say` now gets the speaking pace too (it goes through the conversation voice). The long talk for `talk` is the persona's `[check] longTalk`. Messages are English.
- Other speakers: `[persona] speakerNames` (default Claude), as before; the log, extraction, diary, closeness and recall use it. The warm-up sentence is the language pack's `warmupText` (`[talk] warmup` turns it off); it no longer applies the react delivery.
- Memory files: the log and memory are `log.db` and `memory.db` in the memory module's data folder (were `[memory] logPath` and `path`). `[memory] channelId` is the name conversations are filed under (the old bot used its voice channel id; set it to go on with an old log), and `ownerId` is the owner's id in the log and closeness (the old bot used the Discord id). How to move the old files is decided in step 6.
- The prototype-file check in the memory store is gone (it renamed a memory.db from before the design, 2026-11-14).
- Discord: slash commands are generated from the commands, each with one text option `args` (`/say args:hello` instead of `/say text:hello`); the owner gets `observe talk control memory` (no `admin`) unless `discord.ownerPermissions` says otherwise.
- Discord: `stay`, `voiceChannelId`, `channelWindowMinutes` and `leaveAfterMs` are the character's settings now (which call to join, when to answer in a channel). `discord.voice = false` replaces `--no-join`.
- Discord: a channel message that was only the bot's mention arrives as empty text with `mentioned: true` (the old app turned it into a Japanese note; the character does that now).
- `embed:setup` no longer measures the delay to speech synthesis (moves to nimbi-desktop).
- Not ported (they belong with the language pack or the character): `tts:check` (Japanese sample sentences), `stt:bench` (Japanese stop words and recordings), `embed:bench` and its recall scoring (memory eval data).

## Next

- **Step 5 is done.** The measuring tools go with step 6, which is the measuring: the memory eval sets (`memory:eval`, `memory:long`, `memory:midterm`, `memory:review`, `memory:years`, `memory:history`, `memory:topics`, `memory:diary`, `memory:length`, `memory:feeling`, `memory:relation`), `dialogue:through`, `dialogue:proactive`, `tts:check`, `stt:bench`, `embed:bench`. They need Japanese material, so they go with the brain (its eval sets, §6) or the language pack.
- `config set` is not made: whether it should write `config/local.toml` (its comments would be lost) is for the owner to decide; for now change the file and `restart`.
- Step 6: a config for the whole Japanese set under `nimbi run`, in a folder of its own, without joining voice; then the real run with the owner (the bot token is shared with the old bot).

Porting order is `docs/DESIGN.md` §9. Next is step 5: the character into `nimbi-brain` (one repository; each behaviour its own module inside, §4), every LLM instruction into `nimbi-persona-default` (Japanese first), word material into `nimbi-lang-ja`; `nimbi run` loads them from a config, and nimbi-desktop (the GUI) comes last. The real Discord run happens with the owner, at the latest in step 6.

## Open

- License (not chosen yet; the owner decides before going public).
- npm org `@arklight` is free as of 2026-11-24 and not yet reserved.
- The GitHub org domain verification for arklight.cc is not done yet.
- No English speech recognition models yet (step 7).
- English speech synthesis (step 7): AivisSpeech and VOICEVOX read Japanese only. Candidates: Kokoro through sherpa-onnx (already used by nimbi-stt, local), Piper, or an OpenAI-compatible speech API. Choose by measuring speed and listening; ask the owner before downloading models.
