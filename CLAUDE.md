# Working in this repository

- **Read `docs/HANDOFF.md` first.** It says what is done, the project rules, and what comes next.
- When asked how far things are, check `docs/HANDOFF.md` and `git log`, not a conversation summary.
- A commit that changes the state (adds a feature, changes a decision) updates `docs/HANDOFF.md` in the same commit.
- Design decisions live in `docs/DESIGN.md`. These two docs cover the whole project, including the module repositories (`../nimbi-<name>`).
- **Never commit or display secrets or the owner's private information.** `.env`, `config/local.toml`, `data/` and `.private-words` stay out of git. The pre-commit check (`scripts/check-private.mjs`) must stay enabled; never bypass it with `--no-verify`.
- English for code, comments, docs and prompts. Japanese only inside the Japanese language pack and the Japanese persona, and in tests or sample data that check Japanese text handling (CJK cleanup, Japanese models).
