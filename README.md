# nimbi-kernel

**nimbi** (pronounced *NIM-bye*) is a base for AI characters that talk with you in voice and text.

This repository holds only the kernel: module loading, the event bus, services, config, logging and shell-like commands (later the window and permissions). Every module (speech recognition, speech synthesis, LLM, embeddings, audio, Discord, ...) is its own `nimbi-<name>` repository and depends only on this one. The character and the desktop app live in `nimbi-desktop`.

Status: early. Not ready for use yet. See `docs/DESIGN.md`.
