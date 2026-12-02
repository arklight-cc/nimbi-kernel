# nimbi-kernel

**nimbi** (pronounced *NIM-bye*) is a base for AI characters that talk with you in voice and text.

This repository holds only the kernel: module loading, the event bus, services, config, logging and shell-like commands (later the window and permissions). Every module (speech recognition, speech synthesis, LLM, embeddings, audio, Discord, ...) is its own `nimbi-<name>` repository and depends only on this one. The character and the desktop app live in `nimbi-desktop`.

Status: early. Not ready for use yet. See `docs/DESIGN.md`.

## License

nimbi-kernel is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE).

If you run a changed version for others to use over a network (a bot, a service), you must offer them its source
(the license's section 13).
