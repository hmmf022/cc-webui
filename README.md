# codex-webui

🇯🇵 [日本語版はこちら](README.ja.md)

A minimal browser chat UI for the [Codex CLI](https://github.com/openai/codex).
Codex itself is not modified: each message launches `codex exec --json` (and `codex exec resume <thread_id>` from the second message on), and its output is streamed to the page.

No external packages are used — only the Node.js standard library.

## Start

```sh
node server.js
```

The startup log prints `http://localhost:8788/?t=...`; open it in your browser. The `?t=` token changes every time the server starts.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8788` | Port to listen on (bound to `127.0.0.1` only) |
| `CODEX_BIN` | `codex` | The codex command to launch |
| `WEBUI_DATA_DIR` | `~/.codex-webui` | Where the conversation list and on-screen history are stored |

Login and the model destination (`model_provider` etc.) follow Codex's own settings (`~/.codex/config.toml`, `CODEX_HOME`). Check first that `codex exec "hello"` answers in a terminal.

## Features

- Dashboard: start a conversation in a working folder, list conversations (replying / idle), remove one from the list
- Chat: send messages (Ctrl+Enter also sends), Markdown replies, commands run and their output, stop

## What Codex is allowed to do

Codex is launched with `-s workspace-write -c approval_policy="never"`: it can modify files inside the working folder and never asks for approval.
`codex exec` automatically declines approval requests, so there is no allow/deny UI.

## Limitations

- The on-screen history is recorded by this server; Codex's own records (`~/.codex/sessions`) are not read. Turns continued in a terminal do not appear here.
- Removing a conversation from the list leaves Codex's records in place.
- The UI is Japanese only.
