// 2026-12-11 連続スイープ 1341 #6: メッセージ検索のクエリパーサー
// (has:/from:/since:/until:/before:/after: 演算子)。元はグループ検索
// (src/app/api/groups/[id]/messages/search/route.ts) のローカル関数で、
// DM検索 (src/app/api/dm/[userId]/route.ts) と共通化するため切り出した。
// 挙動は切り出し前と同一 (JST 解釈の日付・重複演算子は 400)。
// 2026-12-12 日次 検索 #5: before:/after: はサーバー横断検索と同じく
// until:/since: の別名として受け付ける (戻り値の since/until に畳む)。
export type ParsedMessageSearchQuery = {
  // 2026-12-13 連続スイープ 1541 #66: 本文キーワードは語ごとの配列で返す。
  // 従来は空白結合した1文字列で、複数キーワードがフレーズ一致になっていた。
  // 呼び出し側は各語を AND (全語含む) で判定する。引用符フレーズは1要素。
  text: string[];
  // 2026-12-13 連続スイープ 2341 #50: text のうち引用符で囲まれていた
  // ものの内訳。呼び出し側が「画像」等の語を添付検索へ変換する際に、
  // リテラル検索の意図の引用符付き語を変換対象から外すために使う。
  quotedText?: string[];
  from: string | null;
  since: Date | null;
  until: Date | null;
  has?: string | null;
  error?: string;
};

export function parseQuery(q: string): ParsedMessageSearchQuery {
  // 2026-12-13 連続スイープ 2341 #49: 単引用符 from:'名前 苗字' も
  // サーバー横断検索と同じく1トークンとして受ける。
  const rawTokens = q.match(/from:"[^"]*"|from:'[^']*'|"[^"]*"|\S+/gi) ?? [];
  const text: string[] = [];
  const quotedText: string[] = [];
  let from: string | null = null;
  let since: Date | null = null;
  let until: Date | null = null;
  let has: string | null = null;
  // 2026-12-07 連続スイープ 2341 #14: 投稿検索と同じ JST 解釈の日付パーサー。
  const parseJstDate = (str: string, endOfDay: boolean): Date | null => {
    const [y, m, d] = str.split("-").map(Number);
    if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
    const dt = new Date(`${str}T${endOfDay ? "23:59:59.999" : "00:00:00"}+09:00`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };
  for (let i = 0; i < rawTokens.length; i++) {
    const raw = rawTokens[i];
    const quoted = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2;
    const fromQuoted = /^from:"[^"]*"$/i.test(raw) || /^from:'[^']*'$/i.test(raw);
    // 2026-12-13 連続スイープ 0741 #32: 未閉じ・中途半端な引用符は
    // 無言でリテラル検索に落とさず 400 で知らせる (投稿検索と同じ)。
    if (raw.includes('"') && !quoted && !fromQuoted) {
      return { text: [], from: null, since: null, until: null, error: `引用符 "..." は閉じて入力してください: ${raw}（例: "hello world"）` };
    }
    // 2026-12-13 連続スイープ 2341 #49: 未閉じの単引用符 from: も
    // 無言で名前の一部にせず 400 (サーバー横断検索と同じ)。
    if (/^from:'/i.test(raw) && !fromQuoted) {
      return { text: [], from: null, since: null, until: null, error: `from: の引用符が閉じていません: ${raw}（例: from:'山田 太郎'）` };
    }
    const t = quoted ? raw.slice(1, -1) : raw;
    // 2026-12-13 連続スイープ 0741 #32: 引用符フレーズは演算子判定を
    // 飛ばして本文のリテラルとして扱う。従来は引用符を剥がしてから
    // 判定していたため "has:image" 等の literal 検索が演算子になっていた。
    if (quoted) {
      if (t) {
        text.push(t);
        quotedText.push(t);
      }
      continue;
    }
    // 2026-12-07 連続スイープ 2141 #5: チャンネル検索と同じ has: 演算子。
    // 従来は has:image が本文の部分一致文字として扱われ、実質ヒットしなかった。
    // 2026-12-13 連続スイープ 2341 #48: 値なし has: は本文検索に
    // 落とさず 400 (from: 値なしと同じ)。
    if (/^has:$/i.test(t)) {
      return { text: [], from: null, since: null, until: null, error: "has: の後に image / video / file / link / voice のいずれかを入力してください（例: has:image）" };
    }
    const hm = t.match(/^has:(.+)$/i);
    if (hm) {
      let kind = hm[1].toLowerCase();
      // 2026-12-10 連続スイープ 1341 #7 [Low]: has:voice を追加する
      // (DM版 0541 #9 のグループ側。ボイスは #voice 付き URL で保存される) 。
      // 2026-12-13 連続スイープ 0541 #29: 日本語表記でも打てるよう別名を受ける。
      const kindAlias: Record<string, string> = { "画像": "image", "動画": "video", "ファイル": "file", "リンク": "link", "ボイス": "voice", "音声": "voice" };
      if (kindAlias[kind]) kind = kindAlias[kind];
      if (!["image", "video", "file", "link", "voice"].includes(kind)) {
        return { text: [], from: null, since: null, until: null, error: `has: は image / video / file / link / voice から選んでください: ${t}` };
      }
      if (has !== null) return { text: [], from: null, since: null, until: null, error: `has: は1つまで指定できます: ${t}` };
      has = kind;
      continue;
    }
    // 2026-12-13 連続スイープ 1541 #66: from: だけ (値なし) は本文検索に
    // 落とさず 400。
    if (/^from:$/i.test(t)) {
      return { text: [], from: null, since: null, until: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
    }
    const m = t.match(/^from:(.+)$/i);
    if (m) {
      // 2026-12-07 連続スイープ 2341 #13: 2つ目の from: は投稿検索と
      // 同じく 400 にする（従来は無言で上書きされていた）。
      if (from !== null) return { text: [], from: null, since: null, until: null, error: `from: は1つまで指定できます: ${t}` };
      let value = m[1];
      if (
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) &&
        value.length >= 2
      ) {
        value = value.slice(1, -1);
      }
      // 2026-12-13 連続スイープ 1541 #66: from:@名前 の @ を剥がし、
      // from:"" / from:@ のような空の from は 400 にする (従来は空文字が
      // そのまま検索条件になり壊れていた)。
      value = value.trim().replace(/^@/, "").trim();
      if (!value) {
        return { text: [], from: null, since: null, until: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
      }
      // 2026-12-13 日次 #24: 引用符なしの from: は直後の1トークンだけを
      // 名前として扱い、後続トークンを消費しない。従来は後続を全部
      // 名前側に吸っていたため「from:名前 キーワード」のキーワードが
      // 本文検索にならなかった。空白入りの表示名は from:"名前 苗字" の
      // ように引用符で囲む (プレースホルダ案内も同じ表記)。
      from = value;
      continue;
    }
    // 2026-12-07 連続スイープ 2341 #14: since:/until: を追加する
    // （投稿検索と同じ JST 解釈・形式チェック。重複は 400）。
    const sm = t.match(/^since:(\d{4}-\d{2}-\d{2})$/i);
    if (sm) {
      if (since !== null) return { text: [], from: null, since: null, until: null, error: `since: は1つまで指定できます: ${t}` };
      const d = parseJstDate(sm[1], false);
      if (!d) return { text: [], from: null, since: null, until: null, error: `日付が正しくありません: ${sm[1]}` };
      since = d;
      continue;
    }
    const um = t.match(/^until:(\d{4}-\d{2}-\d{2})$/i);
    if (um) {
      if (until !== null) return { text: [], from: null, since: null, until: null, error: `until: は1つまで指定できます: ${t}` };
      const d = parseJstDate(um[1], true);
      if (!d) return { text: [], from: null, since: null, until: null, error: `日付が正しくありません: ${um[1]}` };
      until = d;
      continue;
    }
    // 2026-12-12 日次 検索 #5: before:/after: はサーバー横断検索と
    // 同じく until:/since: の別名 (重複は until:/since: と合算で 400)。
    // 従来は本文のリテラル検索に落ちて実質 0 件になっていた。
    const bm = t.match(/^before:(\d{4}-\d{2}-\d{2})$/i);
    if (bm) {
      if (until !== null) return { text: [], from: null, since: null, until: null, error: `before: / until: は1つまで指定できます: ${t}` };
      const d = parseJstDate(bm[1], true);
      if (!d) return { text: [], from: null, since: null, until: null, error: `日付が正しくありません: ${bm[1]}` };
      until = d;
      continue;
    }
    const am = t.match(/^after:(\d{4}-\d{2}-\d{2})$/i);
    if (am) {
      if (since !== null) return { text: [], from: null, since: null, until: null, error: `after: / since: は1つまで指定できます: ${t}` };
      const d = parseJstDate(am[1], false);
      if (!d) return { text: [], from: null, since: null, until: null, error: `日付が正しくありません: ${am[1]}` };
      since = d;
      continue;
    }
    if (/^since:/i.test(t) || /^until:/i.test(t) || /^before:/i.test(t) || /^after:/i.test(t)) {
      return { text: [], from: null, since: null, until: null, error: `日付は YYYY-MM-DD 形式で入力してください: ${t}（例: since:2026-01-05）` };
    }
    // 2026-12-13 連続スイープ 2341 #48: 未知の演算子は無言で本文検索に
    // 落とさず 400 (サーバー横断検索と同じ。URL と時刻 12:30 等は対象外。
    // リテラルで探したい場合は引用符で囲む)。
    if (/^[a-zA-Z][a-zA-Z0-9_]*:/.test(t) && !t.includes("://")) {
      return { text: [], from: null, since: null, until: null, error: `対応していない検索演算子です: ${t}（使えるのは from: / has:image / has:video / has:file / has:link / has:voice / since:YYYY-MM-DD / until:YYYY-MM-DD / before:YYYY-MM-DD / after:YYYY-MM-DD）` };
    }
    text.push(t);
  }
  if (since && until && since > until) {
    return { text: [], from: null, since: null, until: null, error: "since: が until: より後の日付になっています" };
  }
  return { text, quotedText, from, since, until, has };
}
