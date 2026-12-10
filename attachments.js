'use strict';
// 発言に添えたファイル。作業フォルダの .cc-webui/uploads/ に保存し、Claude にはパスを添えて渡す。
// 画像と PDF は中身も発言に入れる（ツールで読みに行かずに見られる）。保存もするのは、
// 別のセッションに渡す・会話の圧縮後に見直す・ファイルとして扱わせる、ができるようにするため。
const fs = require('fs');
const path = require('path');
const { msg } = require('./messages');

const UPLOAD_DIR = '.cc-webui/uploads';
const MAX_FILES = 20;
// PDF をそのまま入れると API の 1 リクエストの上限（32MB）に近づくため、大きいものはパスだけ渡す。
// 画像は claude が縮めて送る（9000px 四方・7.7MB の PNG で確認済み）ので上限を設けない。
const PDF_INLINE_MAX = 20 * 1024 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

// 種類はファイル名ではなく先頭のバイトで決める。中身と食い違う種類を付けると API に断られるため。
function sniff(buf) {
  const head = buf.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  if (head.startsWith('%PDF-')) return 'application/pdf';
  return null;
}

// 拡張子を残すため、長すぎる名前は頭から削る。
const safeName = (name) => path.basename(String(name || ''))
  .normalize('NFC')
  .replace(/[^\p{L}\p{N}._-]+/gu, '_')
  .replace(/^\.+/, '')
  .slice(-80) || 'file';

// 画面の表示名は保存名から日時の頭を外したもの。読み直しでも同じ名前になるよう、元の名前は使わない。
const displayName = (stored) => path.basename(stored).replace(/^\d{8}-\d{6}-/, '');

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// 画面から届いた [{ name, data(base64) }] を確かめる。不正なら例外。
function parse(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > MAX_FILES) throw new Error('bad attachments');
  return list.map((a) => {
    if (!a || typeof a.data !== 'string' || typeof a.name !== 'string') throw new Error('bad attachments');
    const buf = Buffer.from(a.data, 'base64');
    if (buf.length === 0) throw new Error('empty attachment');
    return { name: a.name, buf };
  });
}

function ensureUploadDir(cwd) {
  const base = path.join(cwd, '.cc-webui');
  fs.mkdirSync(path.join(cwd, UPLOAD_DIR), { recursive: true });
  // 作業フォルダが git リポジトリでも、添付が git status やコミットに出ないようにする。
  // リポジトリの .gitignore や .git/info/exclude は書き換えない。
  try {
    fs.writeFileSync(path.join(base, '.gitignore'), '*\n', { flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
}

function writeUnique(dir, name, buf) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i <= 100; i++) {
    const candidate = i === 1 ? name : `${stem}-${i}${ext}`;
    try {
      fs.writeFileSync(path.join(dir, candidate), buf, { flag: 'wx' });
      return candidate;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error('too many files with the same name');
}

// 保存して、発言に入れるブロックと画面に出す情報を返す。
function save(cwd, files) {
  if (files.length === 0) return [];
  ensureUploadDir(cwd);
  const prefix = stamp();
  return files.map(({ name, buf }) => {
    const type = sniff(buf);
    // 画面は拡張子で画像かどうかを決める（読み直しでも同じに出すため）。拡張子のない画像には付ける。
    let fileName = safeName(name);
    if (type && type.startsWith('image/') && !IMAGE_EXT.test(fileName)) fileName += `.${type.slice('image/'.length)}`;
    const stored = writeUnique(path.join(cwd, UPLOAD_DIR), `${prefix}-${fileName}`, buf);
    let block = null;
    if (type && type.startsWith('image/')) {
      block = { type: 'image', source: { type: 'base64', media_type: type, data: buf.toString('base64') } };
    } else if (type === 'application/pdf' && buf.length <= PDF_INLINE_MAX) {
      block = { type: 'document', source: { type: 'base64', media_type: type, data: buf.toString('base64') } };
    }
    return { path: `${UPLOAD_DIR}/${stored}`, name: displayName(stored), kind: IMAGE_EXT.test(stored) ? 'image' : 'file', block };
  });
}

// パスの一覧は < で始まる別の text ブロックにする。読み直しでは本文として出さず（store.js の isInjectedText）、
// このブロックから添付を組み立て直す。
function buildContent(text, saved, lang) {
  const content = saved.filter((a) => a.block).map((a) => a.block);
  if (text.trim() !== '') content.push({ type: 'text', text });
  if (saved.length) {
    const lines = saved.map((a) => `- ${a.path}`);
    content.push({ type: 'text', text: ['<attachments>', msg(lang, 'claude.attachments'), ...lines, '</attachments>'].join('\n') });
  }
  return content;
}

function parseNote(text) {
  if (typeof text !== 'string' || !text.startsWith('<attachments>')) return null;
  const found = [];
  for (const line of text.split('\n')) {
    const m = /^- (\.cc-webui\/uploads\/[^\n]+)$/.exec(line);
    if (!m) continue;
    found.push({ path: m[1], name: displayName(m[1]), kind: IMAGE_EXT.test(m[1]) ? 'image' : 'file' });
  }
  return found;
}

module.exports = { parse, save, buildContent, parseNote };
