# The window protocol (version 1)

The window is how other programs (the GUI, a body on screen, tools) connect to a running core
(docs/DESIGN.md §5). This page is for writing one in any language.

## Connecting

- WebSocket, `ws://127.0.0.1:7461` by default. Each message is one JSON object with a `type`, in a text frame.
- Only this PC by default. `[window] host` can be another address only with `remote = true`; to reach it
  from elsewhere, prefer Tailscale or an SSH tunnel to 127.0.0.1 over opening a port.
- Say `hello` within 5 seconds, before anything else.

```json
{ "type": "hello", "version": 1, "token": "..." }
```

The answer is `welcome`, or `error` and the connection closed.

```json
{ "type": "welcome", "version": 1, "core": "nimbi", "name": "gui", "permissions": ["observe", "talk"], "prompt": "nimbi@nimbi:~$ " }
```

| Close code | Why |
|---|---|
| 4001 | wrong token, or something other than hello first |
| 4002 | not a JSON object with a type |
| 4003 | another protocol version |
| 4008 | no hello in time |
| 4029 | too many connections |
| 1001 | the core is stopping or restarting (connect again) |

## Tokens and permissions

Tokens are set in the core's config, each with a name and permissions; the token itself is in `.env`
(at least 24 characters), never in the config.

```toml
[window]
enabled = true

[[window.tokens]]
name = "body"
env = "NIMBI_WINDOW_BODY"
permissions = ["observe"]
```

A launcher that starts the core (the desktop) makes its tokens for each run instead and passes them in the
core's environment, never written anywhere: `NIMBI_LAUNCH_TOKENS` = JSON
`[{ "name": "body", "token": "...", "permissions": ["observe"] }]`. With them the window is on even when the
config does not turn it on.

| Permission | Allows |
|---|---|
| `observe` | following events; commands that only show things |
| `talk` | commands that make her speak or write |
| `control` | joining and leaving calls, stopping her, changing settings |
| `memory` | reading and searching memory |
| `admin` | restart, shutdown, the config |

Each command needs one permission (`man <command>` says which).

## Events

```json
{ "type": "subscribe", "events": ["brain.said", "brain.mood", "speech.level", "brain.sleep"] }
```

Names, `prefix.*` or `*`. A new `subscribe` replaces the last one; `[]` stops them. Needs `observe`.
Each event comes as

```json
{ "type": "event", "name": "speech.level", "at": 1764316800000, "data": { "level": 0.21 } }
```

`at` is milliseconds since 1970. Binary data (sound) is left out of `data`; `voice.audio` and
`voice.other` (raw sound) are never sent. A connection that falls far behind misses events until it
catches up.

The events and their data are the kernel's `src/contracts.ts` and each module's own (`declare module`).
For a body, this is all it needs (kernel contracts, whatever character runs):

| Event | Data |
|---|---|
| `speech.level` | `level`: how loud her voice is going out, 0 to 1: at a sound's first frame, then about every 60 ms, 0 when she stops |
| `body.feeling` | `feeling`: the feeling she shows now, one of the character's own words (its persona's moods); the body's settings say how each looks |
| `body.state` | `state`: `awake`, `drowsy` (dozing, just woken), `asleep`, or `away` (in bed, not there) |
| `hear.start`, `hear.stop` | the owner started and stopped speaking (she is listening) |

`body.state`, `body.feeling`, `speech.heard`, `voice.joined` and `voice.left` are sticky: the last one of each is sent as
soon as a connection starts following it, in the order they came, so a body or a GUI that connects late shows how she is
now, and whether she is in a call (`[window] sticky`).

## Commands

The same commands as the terminal, as one line each.

```json
{ "type": "command", "id": "7", "line": "status" }
```

Each line of output, then the exit code:

```json
{ "type": "output", "id": "7", "stream": "out", "line": "core: nimbi" }
{ "type": "result", "id": "7", "code": 0 }
```

Codes as in a shell: 0 ok, 1 failed, 2 bad usage, 126 permission denied, 127 not found. `id` is the
client's own, unique among its running commands (at most 4 at once). Long ones (`logs -f`) run until

```json
{ "type": "cancel", "id": "7" }
```

`restart` closes every connection (1001); connect again.

## Errors

```json
{ "type": "error", "message": "...", "id": "7" }
```

`id` when it is about a command.
