'use strict';
// サーバ側の文言の対訳表。画面に返すエラーと、許可の拒否として Claude に渡す文、起動時のログに使う。
// 画面に常に出る文言は public/i18n.js にある。

const MESSAGES = {
  ja: {
    'log.noDefaultDir': '作業フォルダが存在しません: {dir}',
    'log.listenFailed': '待ち受けに失敗しました: {detail}',
    'log.defaultDir': '既定の作業フォルダ: {dir}',
    'log.url': '開く URL:          {url}',

    'claude.userDenied': 'ユーザーがブラウザで拒否しました。',
    'claude.userInterrupted': 'ユーザーが中断しました。',
    'claude.processEnded': '会話のプロセスが終了しました。',
    'claude.askFailed': 'Web UI に問い合わせできなかったため拒否しました: {detail}',

    'err.cwdNotAbsolute': '作業フォルダは絶対パスで指定してください',
    'err.noFolder': 'フォルダが存在しません: {dir}',
    'err.badSessionId': 'session_id の形式が正しくありません',
    'err.sessionNotFound': 'この session_id の会話が見つかりません',
    'err.diffTooLarge': '差分が大きすぎます',
    'err.gitFailed': 'git {command} に失敗しました: {detail}',
    'err.noSuchBranch': 'そのブランチはありません',
    'err.noSuchCommit': 'そのコミットはありません',
  },
};

function msg(lang, key, vars = {}) {
  const text = (MESSAGES[lang] && MESSAGES[lang][key]) ?? MESSAGES.ja[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

// 画面から来たリクエストの言語。
function langOf() {
  return 'ja';
}

// 起動したターミナルの言語（ログと、ブラウザが関わらない場面で使う）。
function serverLang() {
  return 'ja';
}

// 文言を言語に依存しないまま投げ、返すときに言語を選ぶためのエラー。
function keyedError(key, vars, code) {
  return Object.assign(new Error(msg('ja', key, vars)), { msgKey: key, msgVars: vars, code });
}

module.exports = { msg, langOf, serverLang, keyedError };
