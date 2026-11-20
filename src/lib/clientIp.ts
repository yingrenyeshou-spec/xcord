// クライアント IP の取得 (レート制限のキー用)。
//
// 以前は全ルートで `X-Forwarded-For` の「先頭の値」を使っていたが、先頭はクライアントが
// 自由に書き換えられる (リクエストに偽の X-Forwarded-For を付けるだけで、リクエストごとに
// 別 IP として扱われ、IP 単位のレート制限を丸ごと回避できる)。
// プロキシは自分が見た接続元を「末尾に追記」するので、信頼できるのは右側の値。
//
// TRUSTED_PROXY_HOPS = アプリの手前に居る信頼できるプロキシ (Render のロードバランサ等) の段数。
//   N を設定すると「右から N 番目」を採用する (偽装された左側の値は無視される)。
//   未設定の場合は従来どおり先頭の値を使う (互換性維持。ただし偽装可能なので、本番では必ず設定すること)。
//   正しい段数の調べ方: 一時的に `console.log(req.headers.get("x-forwarded-for"))` を出し、
//   自分の実 IP が右から何番目に現れるかを数える。
//
// 戻り値は net.isIP を通った文字列のみ (不正・巨大な文字列がレート制限のキーに
// なってメモリを食うのも防ぐ)。取れなければ "unknown"。
import { isIP } from "node:net";

function parseHops(): number {
  const n = Number.parseInt(process.env.TRUSTED_PROXY_HOPS || "", 10);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : 0;
}

type HeaderBag = Headers | Record<string, string | string[] | undefined> | null | undefined;

function readHeader(headers: HeaderBag, name: string): string {
  if (!headers) return "";
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) || "";
  const v = (headers as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(v) ? v.join(",") : v || "";
}

export function getClientIp(headers: HeaderBag): string {
  const xff = readHeader(headers, "x-forwarded-for");
  const list = xff
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 20);
  const hops = parseHops();
  let candidate = "";
  if (list.length > 0) {
    candidate = hops > 0 ? list[Math.max(0, list.length - hops)] : list[0];
  } else {
    candidate = readHeader(headers, "x-real-ip").trim();
  }
  return candidate && isIP(candidate) ? candidate : "unknown";
}
