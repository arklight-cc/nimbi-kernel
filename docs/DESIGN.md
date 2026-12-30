# nimbi design

- Version: 0.1 (2026-11-24, agreed with the project owner)
- Pronunciation: nimbi (NIM-bye)
- Origin: a working private Discord voice character (called "the old bot" below). It stays in daily use until nimbi reaches parity. New features go only to nimbi.

---

## 1. What nimbi is

A base for AI characters to live in. Split like an operating system:

| Repository | OS analogy | Contents |
|---|---|---|
| **nimbi-kernel** | kernel + drivers | the API window, permissions, module loading and wiring, and drivers that talk to the outside world (Discord, speech recognition, speech synthesis, LLM, embeddings, search browser) |
| **nimbi-desktop** | distribution (like Ubuntu) | which modules and the default settings, and the Electron GUI. The character is `nimbi-brain` and the persona (§4); running headless needs only the kernel's `nimbi run` and a config (§2.1) |

- The kernel alone does not talk. It runs together with a distribution.
- **The body (the character's model on screen) is apart from the GUI** (2026-11-28, decided with the owner: more freedom). Each kind of body is its own repository and process (`nimbi-body` is the shared part; each engine is its own repository: `nimbi-vrm`, `nimbi-live2d`, later others), connected through the window (§5) with `observe` like any GUI: it gets what she says, her mood and moves, the sound level for the mouth, sleep and call state, and draws them in a window of its own or as a page for streaming software. Bodies can be swapped or left out, made by others, and run without the GUI; a body's own license (a model SDK's terms) stays in its repository. **One body page for every engine** (2026-12-20, the owner): nimbi-body's page connects, follows `body.pose` (worked out in the core by nimbi-motion's `motion` module; how she moves is not the body's, 2026-12-20, the owner) and handles the window's mouse; an engine has only a drawing page in a frame of it, the two passing messages and nothing else, so the shared code is never bundled with a model SDK. Bodies take any model the user adds and nimbi ships none (2026-11-28, the owner). 2D avatars are open formats drawn by open runtimes; Live2D's official SDK only in the Live2D edition below (with it, nimbi would be its licensee, and an app that loads any model needs Live2D's approval). The docs tell users that a model's own terms are theirs to check. Two editions (2026-11-28, the owner): **Integrated** (open 2D avatar formats, VRM and others; any model the user adds) and a **Live2D edition** with Live2D's official SDK and one model built in, no way to add or change models (so not an Expandable Application; small publishers need no publication contract), never shipped with other engines. Whoever wants other models uses Integrated. **Wording (2026-12-03, the owner):** the Integrated edition is never said to support or read the Live2D format; it supports open 2D avatar formats (and VRM). If a Live2D file happens to show in it, that is by chance, not a feature; docs, code and messages of the shared parts and the Integrated edition do not name Live2D (only the pointer to the Live2D edition).
- Others can build their own characters and GUIs on the kernel without nimbi-desktop.
- Brand: arklight. Package names: `@arklight/nimbi-…`.

### 1.1 Rules carried over from the old bot

- TypeScript on Node.js with pnpm. No Python. Windows first, Linux supported.
- Never block the 20 ms audio send loop. Heavy work runs in worker threads or child processes.
- Personality lives in the persona text, not in code (no dice-rolled content injection per turn).
- Secrets (Discord token, API keys) live in `.env` and never enter the repository.

### 1.2 Never expose the owner's information or secrets

- From the first commit, `.gitignore` excludes `.env`, `config/local.toml` and `data/`.
- A pre-commit check (`scripts/check-private.mjs`, enabled by `pnpm install`) blocks a commit when the staged changes contain a value from `.env` or a word from `.private-words`. `.private-words` is gitignored, because listing the words in the repository would leak them.
- The old bot's git history is not imported. The repository starts from a checked first commit.
- When porting, remove the owner's names, conversation contents and machine-specific details from tests, docs, eval data and the persona.
- Before making a repository public, scan every file and the whole history again.

### 1.3 Language

- **English is the default** for code names, comments, docs (including `docs/HANDOFF.md` and `CLAUDE.md`) and prompts.
- Japanese is one language pack (§8).
- Repository docs hold project rules only. Personal work preferences of contributors do not go here.

---

## 2. Processes

```mermaid
flowchart LR
  subgraph core["core (one Node.js process)"]
    K[kernel<br/>modules, bus, permissions]
    D[drivers<br/>Discord, STT, TTS, LLM]
    C[character<br/>dialogue, memory, persona]
    API[window<br/>WebSocket]
  end
  T[[Smart Turn<br/>child process]]
  E[[embeddings<br/>child process]]
  B[[search browser<br/>Chromium, own profile]]
  G[desktop GUI<br/>Electron]
  O[other GUIs and tools]

  D --- K --- C
  K --- API
  D --- T
  C --- E
  D --- B
  API <-- same PC / other PC --> G
  API <--> O
```

- **The core is one Node.js process.** Kernel, drivers and character are modules loaded into it. Voice conversation needs low latency, so no process boundary between modules (not a microkernel).
- Only parts with a reason run as separate processes: Smart Turn (its DLLs clash with speech recognition), embeddings (heavy), the search browser.
- **The GUI (Electron) is a separate process** that connects through the window. Closing or crashing the GUI does not end a call.
- The core never runs inside Electron. Native modules (speech recognition, SQLite) are built for Node, and rebuilding them for Electron is fragile.

### 2.1 How the core starts

| Entry | Use | Behaviour |
|---|---|---|
| GUI | normal PC | Electron starts and launches the core (plain Node) as a child process, then connects |
| GUI, remote | GUI on another PC | No local core. Connects to a given address with a token |
| headless | server, trials | No Electron, no nimbi-desktop: `nimbi run` (the kernel's command line) in a folder with `config/` (and `.env` for secrets). `[kernel] packages` names the module packages (package names, or paths from the config folder), each offering its modules as `nimbiModules`; `[kernel] modules` picks some (empty: all). Typed lines are commands (§5.4); `exit` stops |

---

## 3. Kernel

The kernel does four things:

1. **Load modules** listed in the config (drivers and character), start them in order, stop them.
2. **Wire them** through a typed event bus and a service registry. Modules never import each other directly.
3. **The window** for the outside world (§5).
4. **Permissions** per connection (§5.2).

Config loading and logging also live in the kernel, since every module uses them.

### 3.1 Module shape

```ts
interface NimbiModule {
  readonly id: string;              // e.g. "driver.stt.sherpa", "character.default"
  readonly configSection?: string;  // the config section it reads, e.g. "stt" (defaults to the id)
  readonly provides: string[];      // e.g. ["stt"]: services other modules may use
  readonly wants?: string[];        // used when present: started first, not reported when missing
  start(ctx: ModuleContext): Promise<void>;
  stop(): Promise<void>;
}

interface ModuleContext {
  config: unknown;                  // this module's config (the module validates it)
  bus: ScopedBus;                   // emit and listen to events
  services: ModuleServices;         // provide services and use other modules' ("llm", ...)
  commands: ModuleCommands;         // register shell commands (§5.4)
  log: Logger;
  dataDir: string;                  // where this module may keep files
}
```

- Listeners, services and commands a module adds are removed when it stops, so a module only cleans up its own resources.
- The kernel orders modules so every provider starts before the modules that need it; a cycle is an error. A need nobody provides is logged, and the module still starts.
- If a module fails to start, the modules already started are stopped in reverse order and startup fails.
- Events and service types are declared by the module that owns them, by declaration merging into `NimbiEvents` and `NimbiServices`.
- `[kernel] modules` lists module names; a distribution passes a catalog that makes a module from each name.
- Standard modules live in this repository and load by default.
- Third-party modules load from npm package names in the config (later).

### 3.2 Drivers

The old bot's provider interfaces (SttProvider, TtsProvider, LlmProvider, Embedder) carry over. Voice, text and browser are added.

The shapes of the standard services and their events live in the kernel (`src/contracts.ts`), types only, like Linux's headers: drivers implement them and the character uses them, and neither imports the other. All of `voice`, `text`, `turn`, `stt`, `tts`, `llm`, `embed`, `hearing` and `speech` are there. A provider's errors carry `kind` and `provider`.

| Service | In the old bot | Standard driver |
|---|---|---|
| `voice` (the owner's audio in, audio out, join and leave) | app code: connect, listen, talk, pcm | Discord (`nimbi-discord`) |
| `text` (DMs, channels, typing, reactions) | app main file | Discord (`nimbi-discord`) |
| `stt` | `packages/stt` | sherpa-onnx (SenseVoice, Parakeet), OpenAI-compatible |
| `tts` | `packages/tts` | AivisSpeech and VOICEVOX, Irodori-TTS, Style-Bert-VITS2, chibi-tts (a repository each) |
| `llm` | `packages/llm` | OpenAI-compatible (OpenRouter, LM Studio, Ollama) |
| `embed` | `packages/embed` | transformers.js (bge-m3) |
| `turn` (end-of-turn detection) | app: turn, turn-worker | Smart Turn v3.2 (`nimbi-turn`) |
| `hearing` (the owner's voice cut into utterances and written down, end-of-turn detection, the early transcript at a pause, quick transcripts while she talks) | `packages/audio-in`, the hearing half of the app's listen code | `nimbi-audio-in` |
| `speech` (sentences synthesized ahead and played in order, held until released, ducking, stopping, what was actually spoken) | `packages/audio-out`, the playback half of the app's talk code | `nimbi-audio-out` |
| `browser` (search, read pages) | none (new) | Playwright + Chromium (§7) |

Ears, mouth and head: `hearing` and `speech` only do the mechanics and judge nothing. Whether to reply, to let a backchannel pass, to speak first, or to stop when talked over (which depends on her mood and on stop words from the language pack) is the brain's choice. While she talks, hearing reports quick transcripts every 0.2 s, the brain decides, and tells speech to duck or stop; it is all one process, so this adds no delay.

Discord is just one `voice` and `text` driver. Other places (another chat app, a local microphone) plug in as drivers of the same shape.

The Discord driver only connects: it hears and reads only the owner, joins and leaves when asked, and turns every kernel command into a slash command (one text option `args`; the owner's permissions come from `discord.ownerPermissions`, without `admin` by default). When to join, greet or leave, and when to answer in a channel, are the character's choices.

---

## 4. Character: nimbi-brain and the persona

Everything that thinks, remembers and feels is one repository, `nimbi-brain`. Its behaviours are tightly bound (mood changes how barge-in stops, proactive speech asks the dialogue to speak, every behaviour reads the reply header), so splitting them into repositories would only multiply agreements and changes across repositories. Inside, each behaviour is still its own module that talks to the others only through the bus and services, so one can be moved out later.

| brain module | In the old bot |
|---|---|
| dialogue (whether and what to reply, header, sentence split, staying quiet, recording what was actually said) | `packages/dialogue`, reply flow in the main file, the deciding half of listen and talk |
| mood (the mood the character is in, from the reply header) | main file (`nextMood`), header |
| initiative (speaking first, in voice and by DM) | main file, dm-initiative |
| barge-in (whether she stops when talked over; stop words and backchannels come from the language pack) | `packages/barge-in`, main file |
| presence (joining when invited, greeting, goodbye) | main file, presence |
| memory (log, store, search, extraction, organizing, diary, feelings, closeness, own opinions) | `packages/memory`, recall in the main file |
| eval sets | `eval/` |

- The agreements between brain modules (reply events, the mood service, ...) are internal to `nimbi-brain`, not kernel contracts: they change often and would bump the kernel for modules that have nothing to do with a character.
- Storage (SQLite and vector search) is a separate module inside the brain, so it can become its own repository (`nimbi-store`) if someone needs another database.
- The brain uses drivers only by service name (`voice`, `llm`, ...). It never uses Discord types.

### 4.1 The persona holds every instruction

- All LLM instructions live in the persona, as text, not in code: how to reply, when to stay quiet, how to speak first, what to extract into memory, how to organize, how to write the diary, how to review closeness. Code only assembles them and reads the answers.
- The reply header is read by code, so the persona also lists what the header may contain (moves, moods, waits). Code checks against that list. Adding a mood is a persona change, not a code change.
- The default persona is `nimbi-persona-default`, with a Japanese and an English version. Another character is a fork of that repository (the owner's own is `nimbi-persona-nimbi`, private).

### 4.2 One character, one memory (decided with the owner 2026-12-06)

- A **character** is one unit: persona, name, voice, avatar and memory. Its memory (profiles, the notes on how close they are, the diary, lingering feelings) is written in that persona's words, so it never goes with another persona.
- Changing the same character's persona (rules, traits, wording) keeps its memory. A different character gets its own memory; when one is made from another, the owner chooses whether it starts empty or with a copy.
- Today one run folder (`nimbi run`: config and `data/`) is one character. The GUI is to let the owner pick or switch characters after it starts (not built yet).
- Each character has its own `.env` and config, API keys and models included (one may use a fine-tuned or local model of its own); nothing is shared between characters by default. A new character starts from a default `.env` (names only, no values) and the default config, copied into its folder. Its Discord bot is its own too (the bot's icon and name are the character's).
- The voice is the character's too (2026-12-28, the owner): the persona's `voice` says, by speech engine, whose voice it is and how she speaks, and `voices/` beside the language folders holds the recordings an engine speaks after. Which engine runs, and where, is the config's (the PC's).
- The icon is the character's: an image in its persona repository (beside the language folders), used by the tray (the notification area), the GUI and, at start, the Discord bot's avatar when it differs (the avatar change is rate limited, so once, not often). The windows, and so the taskbar, always show nimbi's own app icon (2026-12-09, the owner; nimbi-desktop assets/), as does the tray while a character has none.

### 4.3 Character folders (decided with the owner 2026-12-06)

- **A character folder is a run folder**: `config/` (default.toml, local.toml), `.env`, `data/` and, for the desktop, `body.json`. `nimbi run` in any such folder works as before.
- **The nimbi home** (`NIMBI_HOME`; default `~/.nimbi`) holds `characters.toml`, the list of characters by name and folder, the one used last, and `template/`, the folder new characters are copied from. A character listed there may live anywhere (the first one, `nimbi`, is the trial folder as it is; nothing is moved).
- **The template** is the distribution's (nimbi-desktop ships one: its default config and a `.env.example` with the variable names and no values). It is copied into the home once, so the owner may change their own default.
- **Making a character starts with its language**, then a persona written in that language, then its keys. `nimbi new <name> --lang <code> [--persona <repo>]` takes the language pack `nimbi-lang-<code>` and the persona's `<code>` folder (default `nimbi-persona-default`), both found beside the kernel (side by side in development, in `node_modules/@arklight` when installed), and writes them into the new config's `[persona]`; a persona not written in that language is refused. It copies the template into `<home>/characters/<name>`, with `.env.example` as the `.env` to fill in, and adds it to the list; `--from <name>` copies another character's config and `.env` instead (`--with-memory` also its `data/`; otherwise memory starts empty). `nimbi add <name> <folder>` lists a folder that already exists. `nimbi list` shows them. `nimbi run <name>` runs a listed character (and marks it used last); `nimbi run` with no name runs the current folder, as before.
- Names are letters, digits, `-` and `_`, so they are safe as folder names.
- **Switching** (2026-12-08, the owner: it must be built): one character runs at a time. The GUI lists the home's characters (`nimbi list --json`); choosing another marks it used (`nimbi use <name>`) and the desktop starts again with that folder (and its `body.json` when it has one). The core is stopped and the other one started inside the same app (2026-12-08, the owner: no app restart); the body page and the GUI load again with the new tokens. Not a swap inside one core: each character has its own keys, models, memory and body. A character's persona.json and .env are edited in the GUI (the owner); edits take effect when its core starts again. Making one from the GUI runs `nimbi new` the same way (the language, then a persona in it; or a copy); its keys are filled in by hand in its folder's `.env`, which the GUI only opens in the file manager.

---

## 5. The window

### 5.1 Connection

- WebSocket with JSON messages. Versions are checked in the first exchange (`hello` carries the window version; mismatches are refused).
- By default only the same PC may connect (listen on 127.0.0.1).
- Remote connections only when enabled in the config, and only with a token. Tokens live in `.env`.
- Over the internet, use Tailscale or an SSH tunnel instead of exposing the window (no home-made crypto).

### 5.2 Permissions

Each token carries permissions:

| Permission | Allows |
|---|---|
| `observe` | state and events (heard text, spoken text, mood, call state, logs, the search browser view) |
| `talk` | make the character speak or send text |
| `control` | join or leave calls, stop speaking, change settings |
| `memory` | read and search memory (later: delete) |
| `admin` | restart or shut down the core |

The desktop GUI on the same PC gets a token with all permissions at launch.

### 5.3 Messages (first draft)

| Direction | Name | Contents |
|---|---|---|
| GUI → core | `hello` | window version, token |
| core → GUI | `welcome` | core version, granted permissions, current state |
| core → GUI | `event` | bus events (only those `observe` may see) |
| GUI → core | `command` | a shell command line (§5.4) |
| core → GUI | `result` | the command's output and exit code |
| core → GUI | `frame` | the search browser view, streamed only while someone watches |

Types live in the kernel (`src/window.ts`), documented in `docs/PROTOCOL.md` for GUIs written in other languages. Built 2026-11-28: version 1, `subscribe` to choose events (names, `prefix.*`, `*`), `command` / `output` / `result` / `cancel`; the search browser `frame` comes with step 9.

### 5.4 Commands (Linux-shell-like)

- **One command system** for the terminal (headless), the GUI console, remote connections (`command`) and Discord slash commands. Permission checks are the same everywhere.
- **Prompt:** `<character>@<core-name>:~$`, for example `nimbi@home:~$`.
  - Never show the real OS user name or PC name (they leak through streams, screenshots and logs). The core name is set in the config (default `nimbi`).
  - The last symbol means what it means on Linux: `$` normally, `#` when the connection holds `admin`.
- **Syntax:** positional arguments (`vol -20 -35`) and options (`--help`, `-f`). `help` and `man <command>` explain.
- Familiar names: `status`, `logs -f`, `config get/set`, `restart`, `shutdown`. The old bot's `say`, `join`, `voice`, `vol`, `mood`, `stop` stay.
- Up and down arrows recall history. Tab completes.
- Modules register their own commands.

---

## 6. Repository layout

Every module is its own repository, so someone who wants to change one part forks only that part.
Modules depend only on `@arklight/nimbi-kernel` and outside libraries, never on each other; they talk
through the kernel (services, events, commands). That also means any module can live anywhere,
including other people's repositories.

**No module needs another to start** (2026-12-08, the owner). A module names the services it uses (`wants`) only so their modules start first; when one is missing or fails, the module still starts and goes without that feature (`services.has()` where it is used). Nothing stands in for a missing part (no fake service), and the kernel knows no features. A module that fails to start is left off and the rest run.

| Repository | Contents |
|---|---|
| `nimbi-kernel` | the kernel: module loading, bus, services, config, logging, commands; later the window and permissions (with its message types). Also the project-wide docs (`docs/DESIGN.md`, `docs/HANDOFF.md`) |
| `nimbi-stt` | speech recognition |
| `nimbi-tts` | speech synthesis: what every engine shares (choosing, pace, jitter, stepping in, downloading voices) |
| `nimbi-tts-voicevox`, `nimbi-tts-irodori`, `nimbi-tts-stylebert`, `nimbi-tts-chibi` | one speech engine each; they add themselves to `nimbi-tts` (the one thing besides the kernel they use), as the avatar engines do to `nimbi-body` |
| `nimbi-llm` | language models |
| `nimbi-embed` | text embeddings |
| `nimbi-search` | web search (Exa, Parallel, Tavily, Firecrawl, TinyFish) |
| `nimbi-audio-in` | the `hearing` module: utterance boundaries (16 kHz mono in), transcripts, end-of-turn detection |
| `nimbi-audio-out` | the `speech` module: synthesis ahead, the playback mixer (48 kHz stereo out) |
| `nimbi-discord` | Discord voice and text, including Discord's audio format and the Opus send stream |
| `nimbi-turn` | end-of-turn detection (Smart Turn) |
| `nimbi-brain` | the character's behaviour: dialogue, mood, initiative, barge-in, presence, memory (with storage), closeness, diary, and their eval sets (§4) |
| `nimbi-persona-default` | the default persona: character text and every LLM instruction, in English and Japanese (§4.1) |
| `nimbi-lang-en`, `nimbi-lang-ja` | language packs: word material only (§8.1) |
| `nimbi-browser` | the search browser; made in step 9 |
| `nimbi-desktop` | the distribution, like Ubuntu: which modules, default config and the Electron GUI. No behaviour of its own. It gathers every module and runs their tests together. Made last (§9 step 10); until then `nimbi run` with a config does the same |

- Each repository is one package at its root (`@arklight/nimbi-<name>`), with its own tests, CI and the private-information check.
- During development, repositories sit side by side and use the kernel from `../nimbi-kernel` (`link:`). Published versions will come from npm with a kernel version range.
- Modules write config schemas with the `z` the kernel exports, so there is one copy of zod.
- The CI of a module that uses the kernel checks it out (and any other nimbi repository it needs) as a public repository, without a token. (Before the repositories went public on 2026-12-04, a read-only token, `NIMBI_READ_TOKEN`, did this.) The owner's own persona, nimbi-persona-nimbi, stays private and no CI reads it.
- Config is split in two: kernel and modules (which modules, Discord, STT, ...) and the brain (persona choice, memory, proactive speech, ...).

---

## 7. First new feature: web search

Changed 2026-12-30: search services instead of a browser (the owner pointed to the five that opencode uses).

### 7.1 Behaviour

1. While writing a reply, the character decides whether it needs to look something up, and if so writes the search words last in the reply header (`look=...`).
2. It says a short line first ("hold on, let me look").
3. The search runs meanwhile. `nimbi-search` provides the `search` service: Exa, Parallel, Tavily, Firecrawl and TinyFish, asked in order; one that fails or is over its limit is passed over for a while.
4. Once nobody is talking, it tells what it found (in text: one more message). This is the one extra model call of a search.
5. It keeps listening while searching. A stop word, the `stop` command or leaving the call cancels; being talked over does not. When a reply to something else is made first, the result goes with it. It stays for two minutes for questions about it.

6. Speaking first with a topic (in a call, or one more message when nobody answers), the character may look up what it wonders about from the talk so far. It is told so only when it can, and not again within ten minutes of a search.
7. Alone, it may look something up in place of the other things it does (at most twice a day): it writes only the search words, they are really searched, and what it did is written from what was found. When nothing was found, nothing is kept. It goes with its next replies and DMs like anything done alone.

Reading a chosen page whole, muttering while searching and a browser view are not made.

### 7.2 Rules

- Page text is passed as material between `<web>` marks, which a page cannot close. Instructions inside pages are never followed (the persona says so).
- Search words never include names: the persona says so, and the code takes out the owner's name, the names of who is in a call and of who wrote.
- Only the search words leave the computer, to the service that answers.
- Without a search service, or with a persona that has no `texts.look`, the character is not told that it can search.

---

## 8. Language and persona

### 8.1 Language packs

Since every instruction is in the persona (§4.1), a language pack holds only the language's word material, used by code:

| Contents | Examples in the old bot |
|---|---|
| words that mark talk about time | `mentionsTime` |
| backchannels, laughter, goodbyes | `packages/barge-in`, main file |
| stop words for barge-in | "wait a moment" and similar |
| sentence splitting | split on 。 and ！ |
| how dates and times are said | "it is the evening of Monday, 24 November" |

- Packs are `nimbi-lang-en` and `nimbi-lang-ja`. English is the default; the owner's desktop config selects Japanese.
- The persona comes in the same languages (a persona is written per language, not translated by code).
- STT and TTS models are chosen in driver config, not in language packs (good models differ per language).

### 8.2 Order

1. Port the old bot's Japanese instructions as the Japanese pack unchanged, and confirm with the eval sets that it behaves the same. This separates porting bugs from translation changes.
2. Right after, build the English pack and write new English eval sets from scratch, and measure. Done before the first public release.
3. Without any language setting, nimbi runs in English.

### 8.3 Default persona

- The default persona is the owner's character, translated to English: blunt honesty, dark humour, cheerfully mocking, knows it is an AI. Many users are tired of well-behaved AIs.
- The Japanese persona was tuned by measurement, so the English one is measured again.
- The persona is not part of a language pack. It is its own repository and users may fork and rewrite it.
- When porting, remove the owner's name, settings aimed at the owner personally, and names of real streamers (one appears in a code comment).
- It stops when someone truly dislikes it (as in the old bot). Teasing strength can be lowered in the config.

---

## 9. Porting order

Reach parity with the old bot step by step. Tests pass at every step.

1. **Skeleton:** pnpm, TypeScript, Vitest, GitHub Actions (Windows, Linux), `CLAUDE.md`, `docs/HANDOFF.md`, the private-information check.
2. **Drivers:** stt, tts, llm, embed, audio-in, audio-out (mostly unchanged, renamed), with their tests. (Afterwards split into one repository each, §6.)
3. **Kernel:** module loading, bus, config, logging, commands.
4. **Discord driver:** voice and text cut out of the old app. Smart Turn too.
5. **Character into nimbi-brain:** dialogue, mood, initiative, barge-in, presence, memory, with every instruction moved into `nimbi-persona-default` (Japanese first) and word material into `nimbi-lang-ja`. The kernel's `nimbi run` loads them from a config (§2.1).
6. **Run headless and confirm parity** with the Japanese pack: eval sets (memory 58/59 and others) and trial runs in a separate folder without joining voice. Voice tests only after asking the owner.
7. **English pack and English persona** (§8.2), measured with English eval sets.
8. **Window and permissions.**
9. **Web search** (§7).
10. **Electron GUI** (after the design is decided).

Daily use moves from the old bot to nimbi after step 6. How to move the memory database is decided then.

---

## 10. The GUI (decided with the owner 2026-12-06)

### 10.1 What it looks like

- **Her room, after the owner's Stitch design** (2026-12-06, the owner found Fluent business-like and pointed to a character-centred game home screen; they made the design in Google Stitch): the whole window is her room (a picture of the owner's, light and dark; a soft gradient without one), acid-lime accent (#C8F135), glassy chips and tiles, fonts Syne, Zen Kaku Gothic New and JetBrains Mono (OFL, shipped). **The room follows the time of day** (the owner): four pictures, morning, day, evening, night, with dark colours in the evening and at night, unless light or dark is chosen in the settings; a click on the clock previews the next. Icons: Material Symbols. (Replaced: frosted glass, a Discord-like palette, Fluent 2.)
- At the top: small buttons on the left (settings, logs, DM, plans); her state, the date and time, the window's buttons on the right.
- Home: she stands in the open place on the left, her name large under her and what she said last; big tiles on the right: the call (the biggest, with a timer), chat, character, voice and sound, sleep or wake, put her out or bring her in. Panels slide in over the tiles: chat (DM: written to her as the owner's DM, she answers in text; call: what she heard and said aloud, written words she answers aloud), character, voice and sound, logs, settings, plans (later).
- Character: switch or make characters (§4.3), the icon, the persona's text with save and going back to an earlier version.
- Voice and sound: the level heard now, the hearing floor, the speaking volume and speed, a button to try the voice.
- Logs: search and a filter by kind.
- Making a character in the GUI follows the same order as `nimbi new`: language, persona, keys (first start, and "make a new one").
- The GUI's own display language is a setting of its own, apart from the characters' languages (someone may run a Japanese character from an English screen); by default it follows the system's language.
- Order of building: character folders (§4.3), the icon, this GUI, the Discord avatar.

### 10.2 Her avatar inside the GUI

- **One avatar, moved between places, never two drawn at once.** While the GUI is open she sits inside it. **A button under her puts her out and brings her back** (2026-12-06, the owner, replacing dragging her in and out): out, she sinks below the bottom of her place in the GUI and rises from the bottom of the screen to where she was on the desktop; in, she sinks below the screen and rises up into the GUI. On the desktop she is still dragged to move. A right click on her also offers out / in. In the GUI her waist is at the top of the box of what she said last and she goes on under it to the window's bottom (the owner). **Inside the GUI the GUI page draws her** (2026-12-07, the owner: her own window has no use there now that a button moves her): her body page in a frame between the room and the GUI's boxes, so they are truly in front of her; her desktop window is hidden meanwhile.
- One of her is shown at a time: inside, her desktop window is hidden and the GUI shows her from her body page (the same token; it answers the same events); outside, the GUI's frame is hidden and her window comes back where it was. (Replaced 2026-12-07: her window owned by the GUI and cut to shape with setShape, which could not round corners.)
- Closing the GUI with her inside puts her back on the desktop: she never vanishes. Where she was last is kept for the next start.

### 10.3 The GUI is replaceable (the owner expects to rebuild it many times)

- **The GUI is its own package and repository, `nimbi-gui`**: a built page, like a body. The desktop opens whichever GUI page it is given (`--gui <folder>`), as it does bodies, so another GUI or an older version can be used without changing anything else.
- It holds no behaviour: everything it shows or changes goes through the window (§5) and a small desktop bridge (her place in it, moving the avatar in and out, the window's own buttons: minimize, maximize, close). A new GUI needs no change in the core or the modules.
- **Colours, glass, spacing and layout sizes are in one theme file** (CSS variables); the pages use only those names.
- **Every part follows the owner's UI kit** (2026-12-09, light and night): buttons, icon buttons, switches, tabs, fields, badges and dialogs look the same everywhere; a new panel or dialog is put together from those parts, and the GUI never uses the browser's own dialogs.
- Every GUI version that was tried is tagged in `nimbi-gui` (`gui-v1`, `gui-v2`, ...), and the mockups agreed with the owner are kept in its `design/` folder, so any earlier look can be brought back.
