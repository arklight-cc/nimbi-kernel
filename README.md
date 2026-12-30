# nimbi-kernel

**nimbi** (pronounced *NIM-bye*) is a base for AI characters that talk with you in voice and text.

This repository holds only the kernel: module loading, the event bus, services, config, logging and shell-like commands (later the window and permissions). Every module (speech recognition, speech synthesis, LLM, embeddings, audio, Discord, ...) is its own `nimbi-<name>` repository and depends only on this one. The [list of repositories](#repositories) is below.

Status: early. Not ready for use yet. See `docs/DESIGN.md`.

## Repositories

nimbi is split into small repositories. These are the public ones, except editions made for one model format.

```
nimbi-desktop
  ├─ starts ─> nimbi-kernel, which loads the modules, a language pack and a persona
  └─ shows ──> her body (nimbi-vrm on nimbi-body) and the settings window (nimbi-gui),
               which talk to the core over its window connection (WebSocket)
```

**On the screen** (these talk to the core over its window connection, see [docs/PROTOCOL.md](docs/PROTOCOL.md))

| Repository | What it does |
|---|---|
| [nimbi-desktop](https://github.com/arklight-cc/nimbi-desktop) | The desktop app: starts the core and shows her body |
| [nimbi-gui](https://github.com/arklight-cc/nimbi-gui) | The settings, log and character pages |
| [nimbi-body](https://github.com/arklight-cc/nimbi-body) | The shared part of every body page, and the interface a body engine fills in |
| [nimbi-vrm](https://github.com/arklight-cc/nimbi-vrm) | A body engine for VRM models, built on nimbi-body |

**Modules** (each depends only on this repository)

| Repository | What it does |
|---|---|
| [nimbi-brain](https://github.com/arklight-cc/nimbi-brain) | Her behaviour: talking, memory, mood, sleep, speaking first |
| [nimbi-llm](https://github.com/arklight-cc/nimbi-llm) | Language models |
| [nimbi-embed](https://github.com/arklight-cc/nimbi-embed) | Text embeddings, for searching memory |
| [nimbi-audio-in](https://github.com/arklight-cc/nimbi-audio-in) | Where an utterance starts and ends |
| [nimbi-turn](https://github.com/arklight-cc/nimbi-turn) | Whether the speaker has finished their turn |
| [nimbi-stt](https://github.com/arklight-cc/nimbi-stt) | Speech recognition |
| [nimbi-tts](https://github.com/arklight-cc/nimbi-tts) | Speech synthesis |
| [nimbi-tts-voicevox](https://github.com/arklight-cc/nimbi-tts-voicevox) | Speech engine: AivisSpeech, VOICEVOX |
| [nimbi-tts-irodori](https://github.com/arklight-cc/nimbi-tts-irodori) | Speech engine: Irodori-TTS |
| [nimbi-tts-stylebert](https://github.com/arklight-cc/nimbi-tts-stylebert) | Speech engine: Style-Bert-VITS2 |
| [nimbi-tts-chibi](https://github.com/arklight-cc/nimbi-tts-chibi) | Speech engine: chibi-tts |
| [nimbi-audio-out](https://github.com/arklight-cc/nimbi-audio-out) | Playback mixing |
| [nimbi-motion](https://github.com/arklight-cc/nimbi-motion) | How she moves, worked out from her events |
| [nimbi-sway](https://github.com/arklight-cc/nimbi-sway) | How she moves, from the voices instead (runs a separate engine program; optional) |
| [nimbi-discord](https://github.com/arklight-cc/nimbi-discord) | Discord voice and text |

**Words and character** (no code dependency)

| Repository | What it does |
|---|---|
| [nimbi-lang-ja](https://github.com/arklight-cc/nimbi-lang-ja) | The Japanese language pack |
| [nimbi-persona-default](https://github.com/arklight-cc/nimbi-persona-default) | The default persona, for anyone |

The repositories refer to each other by relative path (`link:../nimbi-kernel`), so clone them side by side in one folder.

## License

nimbi-kernel is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE).

If you run a changed version for others to use over a network (a bot, a service), you must offer them its source
(the license's section 13).
