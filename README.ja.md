# codex-webui

🇺🇸 [English version](README.md)

[Codex CLI](https://github.com/openai/codex) をブラウザから使うための最小のチャット画面です。
codex には手を入れず、発言のたびに `codex exec --json`（2回目からは `codex exec resume <thread_id>`）を起動して、出力を画面に流します。

依存パッケージはありません（Node.js の標準モジュールだけ）。

## 起動

```sh
node server.js
```

起動ログに `http://localhost:8788/?t=...` が出るので、それをブラウザで開きます。`?t=` の合言葉は起動のたびに変わります。

| 環境変数 | 既定 | 内容 |
| --- | --- | --- |
| `PORT` | `8788` | 待ち受けるポート（`127.0.0.1` だけで待ち受けます） |
| `CODEX_BIN` | `codex` | 起動する codex |
| `WEBUI_DATA_DIR` | `~/.codex-webui` | 会話の一覧と画面の履歴を置く場所 |

codex のログインや送り先（`model_provider` など）は codex 自身の設定（`~/.codex/config.toml`、`CODEX_HOME`）に従います。先にターミナルで `codex exec "hello"` が返ることを確かめてください。

## できること

- ダッシュボード: 作業フォルダを指定して会話を始める、会話の一覧（返答中／待機）、一覧から消す
- 会話画面: 発言（Ctrl+Enter でも送信）、返事の Markdown 表示、実行したコマンドと出力、停止

## codex に許していること

`-s workspace-write -c approval_policy="never"` で起動します。作業フォルダの中は書き換えられ、承認は求めません。
`codex exec` は承認を求められると自動で断るため、画面から許可／拒否する仕組みはありません。

## 制限

- 画面の履歴はこのサーバが自分で残したもので、codex の記録（`~/.codex/sessions`）は読みません。ターミナルで続けた分は画面に出ません。
- 一覧から消しても codex 側の記録は残ります。
- 画面は日本語だけです。
