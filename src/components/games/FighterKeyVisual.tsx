// D-07 (2026-11-26 UI監査): タイトル画面・/gamesハブ用のキャラ絵キービジュアル。
// public/fighter-renders/<char>.png.b64 (512px 透過 PNG の base64 テキスト) を
// fetch して data URI にする。FighterOnline の loadFighterRender と同じ方式で、
// 新規素材は取得しない。重くならないようタイトル画面で6キャラ・ハブで3キャラだけ
// 読む (lazy 読み込み・モジュールレベルでキャッシュ)。読み込み中・失敗時は
// 何も出さない (アイコンだけの従来表示に戻る)。
import { useEffect, useState } from "react";

const RENDER_SRC_CACHE = new Map<string, string>();
const RENDER_FAILED = new Set<string>();

function useFighterRenderSrc(charId: string): string | null {
  const [src, setSrc] = useState<string | null>(() => RENDER_SRC_CACHE.get(charId) ?? null);
  useEffect(() => {
    if (RENDER_SRC_CACHE.has(charId) || RENDER_FAILED.has(charId)) return;
    let alive = true;
    fetch(`/fighter-renders/${charId}.png.b64`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("render not found"))))
      .then((b64) => {
        const uri = `data:image/png;base64,${b64.trim()}`;
        RENDER_SRC_CACHE.set(charId, uri);
        if (alive) setSrc(uri);
      })
      .catch(() => {
        RENDER_FAILED.add(charId);
      });
    return () => {
      alive = false;
    };
  }, [charId]);
  return src;
}

function FighterRenderImg({ charId, size }: { charId: string; size: number }) {
  const src = useFighterRenderSrc(charId);
  if (!src) return null;
  return <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" className="object-contain" style={{ width: size, height: size }} />;
}

/** D-07: キャラ絵のキービジュアル帯 (装飾のみ)。 */
export function FighterKeyVisualStrip({ chars, size }: { chars: readonly string[]; size: number }) {
  return (
    <span className="flex flex-wrap items-end justify-center gap-1" aria-hidden="true">
      {chars.map((c) => (
        <FighterRenderImg key={c} charId={c} size={size} />
      ))}
    </span>
  );
}

/** D-07: タイトル画面のキービジュアル (6キャラ)。 */
export const FIGHTER_TITLE_KEY_CHARS = ["mario", "pikachu", "link", "kirby", "fox", "samus"] as const;
/** D-07: ハブのスマッシュ対戦カードのキービジュアル (3キャラ。タイトル画面の部分集合)。 */
export const FIGHTER_HUB_KEY_CHARS = ["mario", "pikachu", "link"] as const;
