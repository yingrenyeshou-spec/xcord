// 2026-12-11 連続スイープ 1341 #6: メッセージ検索のクエリパーサー
// (has:/from:/since:/until:/before:/after: 演算子)。元はグループ検索
// (src/app/api/groups/[id]/messages/search/route.ts) のローカル関数で、
// DM検索 (src/app/api/dm/[userId]/route.ts) と共通化するため切り出した。
// 挙動は切り出し前と同一 (JST 解釈の日付・重複演算子は 400)。
// 2026-12-12 日次 検索 #5: before:/after: はサーバー横断検索と同じく
// until:/since: の別名として受け付ける (戻り値の since/until に畳む)。
export type ParsedMessageSearchQuery = {
  text: string | null;
  from: string | null;
  since: Date | null;
  until: Date | null;
  has?: string | null;
  error?: string;
};

export function parseQuery(q: string): ParsedMessageSearchQuery {
  const rawTokens = q.match(/from:"[^"]*"|"[^"]*"|\S+/g) ?? [];
  const text: string[] = [];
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
    const t = quoted ? raw.slice(1, -1) : raw;
    // 2026-12-07 連続スイープ 2141 #5: チャンネル検索と同じ has: 演算子。
    // 従来は has:image が本文の部分一致文字として扱われ、実質ヒットしなかった。
    const hm = t.match(/^has:(.+)$/i);
    if (hm) {
      const kind = hm[1].toLowerCase();
      // 2026-12-10 連続スイープ 1341 #7 [Low]: has:voice を追加する
      // (DM版 0541 #9 のグループ側。ボイスは #voice 付き URL で保存される) 。
      if (!["image", "video", "file", "link", "voice"].includes(kind)) {
        return { text: null, from: null, since: null, until: null, error: `has: は image / video / file / link / voice から選んでください: ${t}` };
      }
      if (has !== null) return { text: null, from: null, since: null, until: null, error: `has: は1つまで指定できます: ${t}` };
      has = kind;
      continue;
    }
    const m = t.match(/^from:(.+)$/i);
    if (m) {
      // 2026-12-07 連続スイープ 2341 #13: 2つ目の from: は投稿検索と
      // 同じく 400 にする（従来は無言で上書きされていた）。
      if (from !== null) return { text: null, from: null, since: null, until: null, error: `from: は1つまで指定できます: ${t}` };
      let value = m[1];
      if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
        value = value.slice(1, -1);
      } else {
        // 引用符なし: 後続のトークンを送信者名として消費する。
        const parts = [value];
        while (i + 1 < rawTokens.length) {
          const next = rawTokens[i + 1];
          if (/^[a-zA-Z]+:/.test(next)) break;
          i++;
          parts.push(next.startsWith('"') && next.endsWith('"') && next.length >= 2 ? next.slice(1, -1) : next);
        }
        value = parts.join(" ");
      }
      from = value;
      continue;
    }
    // 2026-12-07 連続スイープ 2341 #14: since:/until: を追加する
    // （投稿検索と同じ JST 解釈・形式チェック。重複は 400）。
    const sm = t.match(/^since:(\d{4}-\d{2}-\d{2})$/);
    if (sm) {
      if (since !== null) return { text: null, from: null, since: null, until: null, error: `since: は1つまで指定できます: ${t}` };
      const d = parseJstDate(sm[1], false);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${sm[1]}` };
      since = d;
      continue;
    }
    const um = t.match(/^until:(\d{4}-\d{2}-\d{2})$/);
    if (um) {
      if (until !== null) return { text: null, from: null, since: null, until: null, error: `until: は1つまで指定できます: ${t}` };
      const d = parseJstDate(um[1], true);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${um[1]}` };
      until = d;
      continue;
    }
    // 2026-12-12 日次 検索 #5: before:/after: はサーバー横断検索と
    // 同じく until:/since: の別名 (重複は until:/since: と合算で 400)。
    // 従来は本文のリテラル検索に落ちて実質 0 件になっていた。
    const bm = t.match(/^before:(\d{4}-\d{2}-\d{2})$/);
    if (bm) {
      if (until !== null) return { text: null, from: null, since: null, until: null, error: `before: / until: は1つまで指定できます: ${t}` };
      const d = parseJstDate(bm[1], true);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${bm[1]}` };
      until = d;
      continue;
    }
    const am = t.match(/^after:(\d{4}-\d{2}-\d{2})$/);
    if (am) {
      if (since !== null) return { text: null, from: null, since: null, until: null, error: `after: / since: は1つまで指定できます: ${t}` };
      const d = parseJstDate(am[1], false);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${am[1]}` };
      since = d;
      continue;
    }
    if (/^since:/i.test(t) || /^until:/i.test(t) || /^before:/i.test(t) || /^after:/i.test(t)) {
      return { text: null, from: null, since: null, until: null, error: `日付は YYYY-MM-DD 形式で入力してください: ${t}（例: since:2026-01-05）` };
    }
    text.push(t);
  }
  if (since && until && since > until) {
    return { text: null, from: null, since: null, until: null, error: "since: が until: より後の日付になっています" };
  }
  return { text: text.join(" ") || null, from, since, until, has };
}
