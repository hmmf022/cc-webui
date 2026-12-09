'use strict';
// 画面の文言の対訳表。HTML に直接書いた文言は data-i18n（textContent）と
// data-i18n-placeholder / -title / -aria-label で指し、apply() で入れ替える。
(() => {
  const MESSAGES = {
    ja: {
      'theme.label': '暗い画面',
      'theme.title': '明るい／暗いを切り替え',
      'conn.lost': 'サーバとの接続が切れました（再接続中）',

      'limits.fiveHour': '5時間',
      'limits.week': '週',
      'limits.reset': 'リセット済み',
      'limits.until': '{pct}%（{time} まで）',
      'limits.asOf': '・{time} 時点',

      'chat.diff': '差分',
      'chat.placeholder': 'Ctrl+Enter で送信',
      'chat.send': '送信',
      'chat.stop': '停止',
      'chat.you': 'あなた',
      'chat.newTitle': '新しい会話',
      'chat.statusPermission': '許可待ち',
      'chat.statusResponding': '応答中…',
      'chat.statusStopped': '停止中（次の発言で再開）',
      'chat.titlePermission': '⚠ 許可待ち｜',
      'chat.titleResponding': '● 応答中｜',
      'chat.blocked': '⛔ {tool} は止められました: {reason}',
      'chat.interrupted': '中断しました',
      'chat.stoppedShutdown': '— サーバを止めたため claude を止めました。次の発言で再開します。',
      'chat.stoppedIdle': '— しばらく使われていないため claude を止めました。次の発言で再開します。',
      'chat.exited': 'claude が終了しました（{reason}）。次の発言で起こし直します。',
      'chat.sendFailed': '送信に失敗しました: {detail}',
      'chat.interruptFailed': '中断に失敗しました: {detail}',
      'chat.answerFailed': '回答の送信に失敗しました: {detail}',
      'chat.noticeNoTranscript': '過去のやり取りは表示できません（Claude Code の保存ファイルが見つかりません）。続きから話すことはできます。',
      'chat.noticeTranscriptError': '過去のやり取りは表示できません（{detail}）。続きから話すことはできます。',
      'perm.title': '許可の確認',
      'perm.allow': '許可',
      'perm.deny': '拒否',
      'perm.allowed': '許可しました',
      'perm.denied': '拒否しました',
      'perm.cancelled': '取り消されました（中断）',
      'tool.result': '✔ {name} の結果',
      'tool.resultError': '✖ {name} の結果（エラー）',
      'report.outside': '作業フォルダの外のファイルは表示できません。',
      'report.openTab': '新しいタブで開く',
      'report.close': '閉じる',
      'report.clickToShow': 'クリックで報告を表示',

      'dash.subtitle': '会話の一覧',
      'dash.newHeading': '新しい会話',
      'dash.newButton': '新しい会話',
      'dash.cwdPlaceholder': '作業フォルダ（絶対パス）',
      'dash.addHeading': 'ターミナルの会話を追加',
      'dash.addButton': '追加',
      'dash.addHere': 'このフォルダで追加',
      'dash.listHeading': '会話',
      'dash.colStatus': '状態',
      'dash.colTitle': '題名',
      'dash.colCwd': '作業フォルダ',
      'dash.colUpdated': '最終更新',
      'dash.empty': '会話はまだありません。',
      'dash.statusPermission': '⚠ 許可待ち',
      'dash.statusResponding': '● 応答中',
      'dash.statusIdle': '待機中',
      'dash.statusStopped': '停止中',
      'dash.noTitle': '（発言なし）{id}',
      'dash.terminal': 'ターミナル',
      'dash.createFailed': '作成できませんでした: {detail}',
      'dash.folderMultiple': '元の作業フォルダの候補が複数あります。どれかを選ぶか、フォルダを入力してください。',
      'dash.folderUnknown': '元の作業フォルダを特定できませんでした（移動・改名・削除された可能性があります）。フォルダを入力してください。',
      'dash.added': '一覧に追加しました。',
      'dash.addFailed': '追加できませんでした: {detail}',

      'diff.docTitle': '差分 - Claude Code',
      'diff.docTitleWith': '差分｜{title} - Claude Code',
      'diff.heading': '差分',
      'diff.baseLabel': '比べる元のブランチ',
      'diff.viewGroup': '表示の形',
      'diff.reload': '再読み込み',
      'diff.tree': '変更したファイル',
      'diff.statusA': '追加',
      'diff.statusD': '削除',
      'diff.statusM': '変更',
      'diff.statusR': '名前変更',
      'diff.statusC': 'コピー',
      'diff.statusT': '種類変更',
      'diff.statusU': '未マージ',
      'diff.untracked': '未追跡',
      'diff.untrackedToggle': '未追跡 {n} 件を表示',
      'diff.untrackedTruncated': '未追跡が多いため、先頭 300 件だけ表示しています。',
      'diff.fileCount': '{n} ファイル ',
      'diff.noChanges': '変更はありません。',
      'diff.loading': '読み込み中…',
      'diff.loadFailed': '読み込めませんでした: {detail}',
      'diff.notRepo': 'この作業フォルダは git の管理下にありません。',
      'diff.noBranch': '（ブランチなし）',
      'diff.mergeBase': '分岐点 {id}',
      'diff.mergeBaseNoCommits': '分岐点 （コミットなし）',
      'diff.mergeBaseUnrelated': '分岐点 HEAD（共通の祖先なし）',
      'diff.noBase': '比べる元なし（未コミット分だけ）',
      'diff.noSuchBranch': '「{name}」というブランチはありません。',
      'diff.mode': '権限: {mode}',
      'diff.renamedFrom': '{from} から{how}（{pct}% 同じ）',
      'diff.tooLarge': '1MB を超えるため表示しません。',
      'diff.binary': 'バイナリファイルのため表示しません。',
      'diff.emptyFile': '空のファイルです。',
      'diff.largeDiff': '大きい差分です（{n} 行）。表示する',
      'diff.toggleFile': '折りたたむ／開く',
      'diff.uncommitted': '未コミットの変更',
      'diff.worktreeNote': 'まだコミットしていない、作業ツリーの変更',
      'diff.commitList': '← コミット一覧',
      'diff.prev': '前へ',
      'diff.next': '次へ',
      'diff.noCommits': '比べる元からのコミットも、未コミットの変更もありません。',
      'diff.scopeRange': '{base} との分岐点から作業中の変更まで',
      'diff.scopeCommit': 'コミット {short}「{subject}」',
      'diff.scopeCommitShort': 'コミット {short}',
      'diff.line': '{n}行目',
      'diff.lines': '{start}〜{end}行目',
      'diff.sideNew': '変更後',
      'diff.sideOld': '変更前',
      'diff.range': '{lines}（{side}）',

      'comment.lineTitle': 'クリックでコメント（Shift+クリックで範囲）',
      'comment.placeholder': 'コメント・質問（Ctrl+Enter で書き溜める、Esc で閉じる）',
      'comment.add': '書き溜める',
      'comment.sendNow': 'すぐ送る',
      'comment.cancel': 'キャンセル',
      'comment.draft': '書き溜め',
      'comment.queued': '送信待ち',
      'comment.delete': '削除',
      'comment.waiting': '{n} 件を、Claude の応答が終わったら送ります',
      'comment.pending': '書き溜めたコメント {n} 件',
      'comment.sendAll': 'まとめて送る',
      'comment.clear': '全部消す',
      'comment.cancelSend': '送信を取り消す',
      'comment.sent': '{n} 件のコメントを送りました。返事は会話のタブに出ます。',
      'comment.sendFailed': '送れませんでした: {detail}',
      'comment.intro': '差分を見てのコメントです。返事はコメントごとに番号を付けてください。',
      'comment.target': '対象: {scope}',
    },
  };

  const lang = 'ja';
  const locale = 'ja-JP';

  const t = (key, vars = {}) => {
    const text = MESSAGES[lang][key] ?? MESSAGES.ja[key] ?? key;
    return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
  };

  const ATTRS = { i18nPlaceholder: 'placeholder', i18nTitle: 'title', i18nAriaLabel: 'aria-label' };
  const apply = (root = document) => {
    document.documentElement.lang = lang;
    for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const [prop, attr] of Object.entries(ATTRS)) {
      const selector = `[data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}]`;
      for (const el of root.querySelectorAll(selector)) el.setAttribute(attr, t(el.dataset[prop]));
    }
  };

  window.I18N = { lang, locale, t, apply };
})();
