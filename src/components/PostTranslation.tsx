"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Languages } from "lucide-react";

// 日本語ユーザーの投稿に外国語の本文があったら、日本語訳を自動表示する。
// - 「日本からのアクセス」の判定はジオIPではなくブラウザ言語 (navigator.language が ja で始まる)。
// - 原文はそのまま表示し、訳文を下に追加する。訳文の下に小さな切り替えボタン付き。
// - 画面に入った投稿だけ翻訳リクエストを送る (IntersectionObserver)。
// - 同じ本文の再リクエストを防ぐため、クライアント側でもメモ化する。
// - 翻訳に失敗したら何も表示しない（原文のまま、エラー表示なし）。

const MAX_LEN = 2000;
const CLIENT_CACHE_MAX = 200;

const JAPANESE_RE = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

// モジュールレベルのメモ化: 再マウント・再レンダリングで同じ投稿を翻訳し直さない
const clientCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

function needsTranslation(text: string): boolean {
  if (!text || text.length > MAX_LEN) return false;
  // URL・メンション・ハッシュタグを除いて判定する（翻訳自体は原文全体を送る）
  const cleaned = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@[\p{L}\p{N}_]+/gu, " ")
    .replace(/#[^\s#]+/g, " ");
  if (JAPANESE_RE.test(cleaned)) return false;
  const latinCount = (cleaned.match(/[A-Za-z]/g) || []).length;
  return latinCount >= 2 && cleaned.trim().length >= 3;
}

export default function PostTranslation({ content }: { content: string }) {
  const isJapaneseUser = useMemo(
    () => typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("ja"),
    []
  );
  const shouldTranslate = isJapaneseUser && needsTranslation(content);
  const [visible, setVisible] = useState(false);
  const [translated, setTranslated] = useState<string | null>(() => clientCache.get(content) ?? null);
  const [showTranslation, setShowTranslation] = useState(true);
  const ref = useRef<HTMLDivElement>(null);

  // 画面に入った投稿だけ翻訳対象にする（フィードを高速スクロールしても大量リクエストにならない）
  useEffect(() => {
    if (!shouldTranslate || translated) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [shouldTranslate, translated]);

  useEffect(() => {
    if (!shouldTranslate || !visible || translated) return;
    let cancelled = false;
    const cached = clientCache.get(content);
    if (cached) {
      setTranslated(cached);
      return;
    }
    let p = inflight.get(content);
    if (!p) {
      p = fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: content }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => (typeof d?.translatedText === "string" && d.translatedText.trim() ? d.translatedText : null))
        .catch(() => null)
        .finally(() => {
          inflight.delete(content);
        });
      inflight.set(content, p);
    }
    p.then((t) => {
      if (cancelled || !t) return;
      clientCache.set(content, t);
      if (clientCache.size > CLIENT_CACHE_MAX) {
        const oldest = clientCache.keys().next().value;
        if (oldest) clientCache.delete(oldest);
      }
      setTranslated(t);
    });
    return () => {
      cancelled = true;
    };
  }, [shouldTranslate, visible, translated, content]);

  if (!shouldTranslate) return null;
  return (
    <div ref={ref}>
      {translated && (
        <div className="mt-2 rounded-xl bg-secondary/40 px-3 py-2">
          {showTranslation && (
            <div className="whitespace-pre-wrap break-words text-[15px] leading-7">{translated}</div>
          )}
          <button
            type="button"
            onClick={() => setShowTranslation((v) => !v)}
            className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:underline"
          >
            <Languages size={12} />
            {showTranslation ? "原文を見る" : "翻訳を見る"}
          </button>
        </div>
      )}
    </div>
  );
}
