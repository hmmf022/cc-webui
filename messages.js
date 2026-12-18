'use strict';
// サーバ側の文言の対訳表。画面に返すエラーと、許可の拒否として Claude に渡す文、起動時のログに使う。
// 画面に常に出る文言は public/i18n.js にある。

const MESSAGES = {
  ja: {
    'log.noDefaultDir': '作業フォルダが存在しません: {dir}',
    'log.listenFailed': '待ち受けに失敗しました: {detail}',
    'log.socketPathTooLong': 'データフォルダのパスが長く、内部の接続口（Unix ソケット、107 バイトまで）を作れません: {path}\nWEBUI_DATA_DIR に短いパスを指定すると起動できます',
    'log.defaultDir': '既定の作業フォルダ: {dir}',
    'log.url': '開く URL:          {url}',
    'log.badArg': '引数が正しくありません: {arg}\n使い方: node server.js [作業フォルダ] [-p|--port <番号>] [--lan [--allow-host <名前>]...]',
    'log.badPort': 'ポート番号が正しくありません: {port}（1〜65535）',
    'log.allowHostNeedsLan': '--allow-host は --lan と一緒に指定してください',
    'log.lanWarning': '注意: サーバモードです。LAN と Tailscale の端末から開けます。通信は暗号化されない http なので、信用できないネットワークでは Tailscale 経由で開いてください。',

    'claude.userDenied': 'ユーザーがブラウザで拒否しました。',
    'claude.userSkippedQuestions': 'ユーザーは質問に答えませんでした。',
    'claude.planRevise': 'ユーザーは計画を承認せず、差し戻しました。直してほしい点:\n{feedback}',
    'claude.attachments': 'ユーザーが添付したファイルです（作業フォルダからの相対パス）。中身がこの発言に入っていないものは、必要ならパスから読んでください。',
    'claude.userInterrupted': 'ユーザーが中断しました。',
    'claude.processEnded': '会話のプロセスが終了しました。',
    'claude.askFailed': 'Web UI に問い合わせできなかったため拒否しました: {detail}',

    'err.cwdNotAbsolute': '作業フォルダは絶対パスで指定してください',
    'err.noFolder': 'フォルダが存在しません: {dir}',
    'err.badName': '名前に改行などの制御文字は使えません（100文字まで）',
    'err.nameTaken': '同じ名前の会話があります: {name}',
    'err.busyCannotTrash': '応答中・許可待ちの会話はゴミ箱に移せません',
    'err.backgroundCannotTrash': 'バックグラウンドの作業が動いている会話はゴミ箱に移せません',
    'err.busyCannotStop': '応答中・許可待ちの会話は止められません',
    'err.backgroundCannotStop': 'バックグラウンドの作業が動いている会話は止められません',
    'title.forked': '{title}（分岐）',
    'err.modelBusy': '応答中・許可待ち・バックグラウンドの作業中は、モデルと effort を変えられません',
    'err.badSessionId': 'session_id の形式が正しくありません',
    'err.sessionNotFound': 'この session_id の会話が見つかりません',
    'err.diffTooLarge': '差分が大きすぎます',
    'err.gitFailed': 'git {command} に失敗しました: {detail}',
    'err.noSuchBranch': 'そのブランチはありません',
    'err.noSuchCommit': 'そのコミットはありません',
    'err.clearNotSupported': 'この画面では /clear は使えません。ダッシュボードで新しい会話を作ってください',
    'err.commandNotAvailable': 'この画面では {command} は使えません',
  },
  en: {
    'log.noDefaultDir': 'Working folder does not exist: {dir}',
    'log.listenFailed': 'Failed to listen: {detail}',
    'log.socketPathTooLong': 'The data folder path is too long for the internal Unix socket (107 bytes max): {path}\nSet a shorter WEBUI_DATA_DIR to start',
    'log.defaultDir': 'Default working folder: {dir}',
    'log.url': 'Open this URL:          {url}',
    'log.badArg': 'Invalid argument: {arg}\nUsage: node server.js [working folder] [-p|--port <number>] [--lan [--allow-host <name>]...]',
    'log.badPort': 'Invalid port number: {port} (1-65535)',
    'log.allowHostNeedsLan': '--allow-host requires --lan',
    'log.lanWarning': 'Warning: server mode. Devices on the LAN and Tailscale can open this UI. Traffic is unencrypted http; on untrusted networks, open it through Tailscale.',

    'claude.userDenied': 'The user denied this in the browser.',
    'claude.userSkippedQuestions': 'The user chose not to answer the questions.',
    'claude.planRevise': 'The user did not approve the plan and sent it back. What to change:\n{feedback}',
    'claude.attachments': 'Files the user attached (paths relative to the working folder). If a file\'s contents are not included in this message, read it from the path when needed.',
    'claude.userInterrupted': 'The user interrupted.',
    'claude.processEnded': 'The conversation process ended.',
    'claude.askFailed': 'Denied because the Web UI could not be asked: {detail}',

    'err.cwdNotAbsolute': 'Specify the working folder as an absolute path',
    'err.noFolder': 'Folder does not exist: {dir}',
    'err.badName': 'The name cannot contain control characters such as line breaks (up to 100 characters)',
    'err.nameTaken': 'A conversation with this name already exists: {name}',
    'err.busyCannotTrash': "A conversation that is responding or waiting for you can't be moved to the trash",
    'err.backgroundCannotTrash': "A conversation with background work running can't be moved to the trash",
    'err.busyCannotStop': "A conversation that is responding or waiting for you can't be stopped",
    'err.backgroundCannotStop': "A conversation with background work running can't be stopped",
    'title.forked': '{title} (fork)',
    'err.modelBusy': "The model and effort can't be changed while responding, waiting for permission, or while background work is running",
    'err.badSessionId': 'Invalid session_id format',
    'err.sessionNotFound': 'No conversation found for this session_id',
    'err.diffTooLarge': 'The diff is too large',
    'err.gitFailed': 'git {command} failed: {detail}',
    'err.noSuchBranch': 'No such branch',
    'err.noSuchCommit': 'No such commit',
    'err.clearNotSupported': '/clear is not supported in this UI. Start a new conversation from the dashboard',
    'err.commandNotAvailable': '{command} is not available in this UI',
  },
};

function msg(lang, key, vars = {}) {
  const text = (MESSAGES[lang] && MESSAGES[lang][key]) ?? MESSAGES.ja[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

// 画面（public/i18n.js）と同じく、第一候補が日本語なら日本語、それ以外は英語。
const pick = (tag) => (/^ja\b/i.test(String(tag || '').trim()) ? 'ja' : 'en');

// 画面から来たリクエストの言語。Accept-Language の第一候補で決める。
function langOf(req) {
  return pick(String(req.headers['accept-language'] || '').split(',')[0]);
}

// 起動したターミナルの言語（ログと、ブラウザが関わらない場面で使う）。
function serverLang() {
  return pick(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
}

// 文言を言語に依存しないまま投げ、返すときに言語を選ぶためのエラー。
function keyedError(key, vars, code) {
  return Object.assign(new Error(msg('ja', key, vars)), { msgKey: key, msgVars: vars, code });
}

module.exports = { msg, langOf, serverLang, keyedError };
