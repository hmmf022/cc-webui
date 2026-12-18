# Claude Code Web UI

🇯🇵 [日本語版はこちら](README.ja.md)

A local-only chat interface for using [Claude Code](https://claude.com/claude-code) from your browser. It simply launches the `claude` command on your own machine and relays its input and output; authentication is Claude Code's own login. No external packages are used — only the Node.js standard library and browser APIs.

<img width="1280" height="800" alt="ccw-readme-en" src="https://github.com/user-attachments/assets/a995376b-1be5-4ad4-97e9-a9d503f01a2d" />

The UI is shown in English or Japanese, following your browser's language setting.

## Quick Start

Requires Node.js and Claude Code (the `claude` command on your PATH, logged in).

```bash
git clone https://github.com/hmmf022/cc-webui.git
cd cc-webui
node server.js /path/to/project
```

Open the URL printed on startup in your browser. See [Usage](#usage) for details.

## Features

- **Chat**: Replies are rendered as Markdown. Tool calls and their results are hidden by default; the Tools button in the header shows them collapsed. While Claude is responding, a spinner and the running tool are shown at the end of the conversation. Running subagents and background commands are listed below the input box (two or more are collapsed into a count that opens on click). Context usage and the conversation's total cost (e.g. Context 30k / 1M (3%) · $0.12) are shown at the right end below the input box. The cost is at API list prices. The working folder's name (hover for the full path) and the git branch are shown at the left below the input box; the branch is checked again after each reply. On narrow screens, the folder, branch, model and context are folded into one line such as "▸ my-project · Opus 5.5 / high · 3%"; tap it to expand. Slash commands such as `/context` work; `/clear`, `/reset`, `/new`, `/help` and `/status` are not available. Shell mode (starting input with `!` in the terminal) is not available either: the input is sent to Claude as a normal message. Claude decides whether to run the command with its own tool, and auto mode checks still apply when it does. Typing `/` at the start of the input box shows matching commands with descriptions (choose with ↑↓, insert with Enter or Tab). Right after the server restarts, candidates appear only after you send one message in that conversation. Compaction is shown as a "Conversation compacted" line
- **Attachments**: Paste an image into the input box (Ctrl+V), drop files onto the page, or choose them with the 📎 button. Images and PDFs are included in the message itself, so Claude sees them without reading a file; other files (Excel, etc.) are passed as paths for Claude to open. Every attachment is also saved in the working folder's `.cc-webui/uploads/`, so it can be handed to another session or looked at again later
- **Approve in the browser**: Runs in auto mode and shows a permission card only for actions that need confirmation. Answer with Allow / Deny
- **Questions and plans**: When Claude asks a question (AskUserQuestion), pick from the choices or type your own answer. A plan from plan mode is shown formatted; approve it, or send it back with what should change
- **Messages between sessions**: When sessions talk to each other with SendMessage (for example, a planner and an implementer), messages received are shown as "From <session>" and messages sent as "→ To <session>", with the full text. Note that in auto mode, Claude Code may block a reply to another session unless you have told that session it may reply
- **Conversation name**: A new conversation (including a fork) gets a name of three letters and three digits, such as `kqz482`, passed to `claude` with `-n`. You can enter your own name in the Name box of the new-conversation form instead; a name already used by another cc-webui conversation is refused. It is Claude Code's name for the conversation, shown in the terminal's `/resume` list and elsewhere. The name is shown below the input box and on the dashboard card. Typing `/rename <name>` in the input box changes it, and the display follows. A conversation added from the terminal keeps the name it already has (the one Claude Code gave it automatically, or else one set with `/rename`). Conversations created before this feature have no name
- **Interrupt**: Stop a response with the Stop button or Esc (same as Esc in the terminal)
- **Send while responding**: Ctrl+Enter sends a message even while Claude is responding (like typing while it works in the terminal). Claude reads it right away at a break in its work, or as the next turn after the response ends. For 5 seconds after sending, it is shown as "Sending shortly" and [Cancel] puts it back in the input box. The button stays [Stop] while responding, so you can't send mid-response from a phone. You can't send while a permission or question card is waiting for you
- **Model and effort**: The new-conversation box on the dashboard lets you pick a model and effort to start with (if you don't, the defaults from your settings file are used). In a conversation they are shown at the right below the input box, like "Sonnet 5.5 / low"; click to change them. A change takes effect on your next message, which restarts `claude` with the new settings and is preceded by a "Switched to model …" line. They can't be changed while Claude is responding, waiting for permission, or while background work is running (restarting would stop it). When "Default" is selected, the values actually used (e.g. Opus 5.5 / high) are shown once a reply has come back in that conversation. The list of models is fetched by starting `claude` once when the server starts. In a conversation, the list returned by `claude` in that working folder is used (it can differ by folder through the `availableModels` setting)
- **Fork**: In a conversation, the [Fork from here] button on the "— success / …s" line that ends a turn opens, in a new tab, a new conversation containing everything up to that turn. The original conversation stays as it is. The button doesn't appear on interrupted turns or on turns run in the terminal. The title is the original title with " (fork)" appended. Claude Code's conversation file is copied up to the fork point when you send the first message in the new conversation. In a forked conversation, [Fork from here] isn't shown on the copied turns until you send your first message
- **Message list**: In a conversation, the [Messages] button in the header lists the first line and time of each of your messages, oldest first. Click one to jump to it. Click outside the list or press Esc to close it (while the list is open, Esc doesn't stop a response)
- **Dashboard**: Lists conversations and opens each one in its own tab. Click the title at the top left of a conversation ("CC" on narrow screens) to go back to the dashboard in the same tab. "Waiting for permission", "waiting for your answer" and "responding" are shown in the list. While waiting for permission or your answer, the conversation tab's icon (a speech bubble with "CC") turns red and the tab title starts with "⚠"; while responding, the icon turns ochre and the title starts with "●". Each time it is opened, Claude Code's conversation files are checked again: conversations whose file is gone are marked "No conversation file", and the last-updated time of conversations continued in the terminal is brought up to date. Up to five recently used working folders are shown below the new-conversation box by folder name (hover for the full path; when names repeat, parent folders are added); clicking one fills in the full path. When there are two or more working folders, a selector next to the heading filters the list and the trash by working folder
- **Trash**: [Move to trash] on a card removes the conversation from the list. Switch to the trash with "List / Trash" next to the heading, then [Restore] or [Delete permanently]. Conversations that are responding or waiting for you can't be moved. Moving one stops its idle `claude`. Deleting permanently removes only this UI's records; Claude Code's conversation file is kept (you can add it back by `session_id`)
- **Stop**: [Stop] on a card stops the idle `claude` of that conversation right away to free memory. The conversation is kept and resumes on your next message. It can't be pressed while responding, waiting for you, or while background work is running
- **Open the working folder**: [Open] on a card in the conversation list or in the conversation header opens the working folder in the file manager. Clicking a file or folder path in a reply (e.g. `sql/a.sql`, `src/`) opens the file manager with that file selected, or that folder; only paths that exist inside the working folder can be clicked. Local mode only; hidden with `--lan`. Tested on WSL (Explorer). Not tested on macOS (`open`) or Linux (`xdg-open`)
- **Add terminal conversations**: Enter a `session_id` to add a conversation started in the terminal and continue it. The original working folder is detected automatically; if it cannot be determined, candidates are offered
- **Resume**: After a server restart, past exchanges (including permission cards, durations and interruption markers) are shown and you can continue from where you left off
- **Embedded HTML and Markdown reports**: `.html` files written by Claude are displayed inside the conversation. New `.md` files created by Claude are rendered there too (only inside the working folder; not on edits). You can also open one by clicking an `xxx.html` or `xxx.md` path in a reply. [Show in folder] opens the file manager with that file selected
- **Diff (PR-style)**: The Diff button in a conversation's header shows the git changes in its working folder like GitHub's pull request page — from the branch point to uncommitted work, in Split or Unified view, with a Commits tab to step through one commit at a time. It refreshes automatically when a response ends
- **Comments on the diff**: Click a line number (Shift-click for a range) to comment on it. Collect comments and send them together (Send all), or send one right away (Send now). They are sent to Claude as a message with the file, lines and code attached; if Claude is responding, they are sent when it finishes
- **Usage limits**: The header of the conversation and the dashboard shows how much of the 5-hour and weekly limits is used (hover to see when each resets), turning yellow when the limit is near and red when it is reached. The value is updated with each reply; after a restart, the last value is shown with the time it was received
- **Light / dark**: Follows the OS setting and can be toggled with the button at the top right
- **English / Japanese**: Japanese if it is the first language in your browser settings, otherwise English. Text the UI sends to Claude (diff comments, the reason for a denial) uses the same language

## Requirements

- Node.js (tested with v24.21.0)
- Claude Code (the `claude` command on your PATH, logged in)

## Usage

```bash
cd cc-webui
node server.js /path/to/project
```

The URL to open is printed on startup:

```
Default working folder: /path/to/project
Open this URL:          http://localhost:8787/?t=...
```

Open that URL in your browser to get the dashboard. The token (`?t=`) is saved in the browser, so afterwards `http://localhost:8787/` alone is enough. When the server restarts the token changes and a prompt appears; paste the newly printed URL there.

- **New conversation**: Enter a working folder (absolute path) and press New conversation. The conversation opens in a new tab
- **Add a terminal conversation**: Enter the `session_id` of a `claude` session and press Add
- **Send**: Ctrl+Enter (also while responding)
- **Attach**: Ctrl+V in the input box, drop onto the page, or 📎 (up to 20 files, 30 MB in total)
- **Stop**: Esc or Stop

If the working folder is omitted, the folder where you ran `node server.js` becomes the default.

Change the port with `-p 9000` (`--port 9000`). It takes precedence over the `PORT` environment variable.

### Server mode (`--lan`)

Use this when running it on a dev server and opening it from devices on the LAN or Tailscale (including phones and tablets).

```bash
node server.js /path/to/project --lan
node server.js /path/to/project --lan --allow-host devbox   # to open it by name
```

- Listens on all addresses and prints a URL for each address of the machine
- Only devices with private addresses (`10.*`, `172.16-31.*`, `192.168.*`) or Tailscale addresses (`100.64-127.*`) can open it
- To open it by name (e.g. `http://devbox:8787/`), pass that name with `--allow-host`
- Traffic is unencrypted http. On untrusted networks, open it through Tailscale
- Only you may use it (see [Terms of use](#terms-of-use))

## Configuration (environment variables)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8787` | Port to listen on. `-p` takes precedence |
| `WEBUI_IDLE_STOP_SECONDS` | `600` | Seconds before the `claude` process of a conversation with no open tab is stopped. It resumes on the next message. Not stopped while background tasks are running. To stop one without waiting, use [Stop] on the dashboard |
| `WEBUI_DATA_DIR` | `~/.local/share/cc-webui/sessions` | Where this UI's own records (see below) are stored. The Unix socket that receives permission requests is also created here, so the path must be at most 88 bytes (88 ASCII characters; one byte less with a 5-digit port). A longer path stops the server at startup with the reason |
| `WEBUI_OPEN_FOLDER` | `1` | Set to `0` to hide [Open] and [Show in folder] and have the server refuse them. Always off with `--lan`, regardless of this setting |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code's config folder. Conversation files are read from its `projects/` |

## What is stored

Claude Code already stores conversation content under `~/.claude/projects/`, so it is not duplicated. The history is rebuilt from there when displayed.

This UI only stores what Claude Code's files do not contain:

- Conversation list info (working folder, title, when it was moved to the trash, etc.)
- Each conversation's model and effort choice, and the values used when running with the defaults
- Where a forked conversation came from (the original conversation and the reply it was forked at). The records below are copied up to the forked turn
- Answers to permission cards
- Turn results (duration, cost)
- Interruption and stop markers

[Delete permanently] removes these records for that conversation.

Folders are created with mode `700` and files with `600`.

Attachments are saved in the conversation's working folder, under `.cc-webui/uploads/`. A `.cc-webui/.gitignore` containing `*` is created there, so they do not show up in `git status` or commits; the repository's own `.gitignore` and `.git/info/exclude` are not changed. They are not deleted automatically; delete the `.cc-webui` folder when you no longer need them.

## Terms of use

It starts the unmodified `claude` command, signed in with your own Claude account, and shows it in the browser.

- Sign-in is done by `claude` itself. This tool does not read, store, or relay credentials, and does not call the Anthropic API directly
- Use it only yourself. Anthropic's Consumer Terms prohibit sharing login information and making your account available to anyone else (Section 2). This also applies with `--lan`
- Check the terms yourself: [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Consumer Terms](https://www.anthropic.com/legal/consumer-terms)

## Security design

It is meant for a single user.

- Listens on `127.0.0.1` only. With `--lan` it listens on all addresses, but only accepts clients with private or Tailscale addresses, and only the machine's own addresses and `--allow-host` names as the Host
- Requires a token generated at each startup (`?t=` in the URL). The browser keeps it in localStorage
- POST requests are checked by Origin; the Host header is also checked (against DNS rebinding)
- Permission requests from Claude Code arrive on a Unix socket (`600`) in the data folder. No token is used, and other users on the same machine cannot connect
- The pages use a CSP that blocks scripts and connections other than this server, and are built with `textContent` only (no `innerHTML`)
- Embedded HTML reports are shown in a sandbox. Their scripts run, but cannot touch this UI, cookies, storage or the API. Only files inside the conversation's working folder are served
- Reports may still load CDN libraries and external images (e.g. for charts)
- The diff view runs read-only git commands without a shell, and only accepts branch names and commit IDs that actually exist
- Opening the working folder only opens a registered conversation's working folder or a file or folder inside it. Paths are checked by their real path to be inside the working folder. The program is started without a shell. With `--lan` the feature is turned off on the server (it would open on the server machine's screen, letting remote devices start a program there)

## Limitations

- Actions blocked automatically by the auto mode classifier are designed to be shown as a red line, but such a block could not be reproduced, so this display is untested
- Tested on Linux (WSL2) with Chromium

## Tests

```bash
node --test
```

The tests in `tests/` start the server with a fake `claude` (`tests/fake-bin/claude`) and exercise the API the UI calls. The real `claude` is not started, so no usage is consumed. HOME, the data folder and the transcript folder point to a temporary folder, so your conversations and any running cc-webui are not touched. Only Node.js and git are needed.

## License

[MIT](LICENSE)
