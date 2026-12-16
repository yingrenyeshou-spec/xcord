// ファイター入口のキービジュアル (タイトル壁画・ハブのエンブレム)。
// public/fighter-renders/<char>.png.b64 (512px 透過 PNG の base64 テキスト) を
// fetch して data URI にする。FighterGame / FighterOnline の loadFighterRender
// と同じ素材・同じ方式で、新規素材は取得しない。
//
// 軽さの方針 (2026-12-14 入口ラウンド):
// - 開いた瞬間に全キャラを並行 fetch しない。壁画は中央の2人だけ即時、
//   残りは 150ms ずつずらして読む (初回表示は CSS のロゴ/スラッシュだけで
//   成立し、キャラ絵は届いた順に滑り込む。レイアウトの高さは固定)。
// - タイトルで読んだ分はブラウザの HTTP キャッシュに残るため、直後の
//   キャラセレクトで同じキャラの顔がすぐ出る。さらにタイトル滞在中、
//   アイドル時に小さいファイル順で最大8人まで 1人ずつ先読みする
//   (prefetchFighterRendersIdle)。全20人の一括プリロードはしない
//   (§45C の意図: ロビーで全プリロード禁止・未キャッシュは色ドットのまま)。
// - 読み込み中・失敗時は絵を出さない (ロゴだけの表示に戻る)。
import { useEffect, useId, useState } from "react";

const RENDER_SRC_CACHE = new Map<string, string>();
const RENDER_INFLIGHT = new Map<string, Promise<string | null>>();
const RENDER_FAILED = new Set<string>();

function loadFighterRenderSrc(charId: string): Promise<string | null> {
  const hit = RENDER_SRC_CACHE.get(charId);
  if (hit) return Promise.resolve(hit);
  if (RENDER_FAILED.has(charId)) return Promise.resolve(null);
  const inflight = RENDER_INFLIGHT.get(charId);
  if (inflight) return inflight;
  const p = fetch(`/fighter-renders/${charId}.png.b64`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error("render not found"))))
    .then((b64) => {
      const uri = `data:image/png;base64,${b64.trim()}`;
      RENDER_SRC_CACHE.set(charId, uri);
      return uri;
    })
    .catch(() => {
      RENDER_FAILED.add(charId);
      return null;
    })
    .finally(() => {
      RENDER_INFLIGHT.delete(charId);
    });
  RENDER_INFLIGHT.set(charId, p);
  return p;
}

function useFighterRenderSrc(charId: string, delayMs = 0): string | null {
  const [src, setSrc] = useState<string | null>(() => RENDER_SRC_CACHE.get(charId) ?? null);
  useEffect(() => {
    if (RENDER_SRC_CACHE.has(charId) || RENDER_FAILED.has(charId)) return;
    let alive = true;
    const timer = setTimeout(() => {
      void loadFighterRenderSrc(charId).then((uri) => {
        if (alive && uri) setSrc(uri);
      });
    }, delayMs);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [charId, delayMs]);
  return src;
}

/**
 * タイトル滞在中のアイドル先読み。キャラセレクトの顔がすぐ出るよう、
 * 指定キャラを 1人ずつ間隔を空けて読み、デコードまで済ませる。
 * 戻り値はキャンセル関数 (画面を離れたら止める)。
 * データセーバー / 低速回線では何もしない。
 */
export function prefetchFighterRendersIdle(charIds: readonly string[]): () => void {
  if (typeof window === "undefined") return () => {};
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g") return () => {};
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const queue = charIds.filter((c) => !RENDER_SRC_CACHE.has(c) && !RENDER_FAILED.has(c));
  const step = () => {
    if (cancelled) return;
    const next = queue.shift();
    if (!next) return;
    void loadFighterRenderSrc(next).then((uri) => {
      if (uri && !cancelled) {
        const img = new Image();
        img.src = uri;
        img.decode?.().catch(() => {});
      }
      if (!cancelled && queue.length > 0) timer = setTimeout(step, 350);
    });
  };
  // 壁画の読み込みと競合しないよう、開いてから少し待ってから始める。
  timer = setTimeout(step, 1400);
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}

function FighterRenderImg({ charId, size, delayMs = 0 }: { charId: string; size: number; delayMs?: number }) {
  const src = useFighterRenderSrc(charId, delayMs);
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      className="object-contain"
      style={{ width: size, height: size }}
    />
  );
}

/** キャラ絵のキービジュアル帯 (装飾のみ)。 */
export function FighterKeyVisualStrip({ chars, size }: { chars: readonly string[]; size: number }) {
  return (
    <span className="flex flex-wrap items-end justify-center gap-1" aria-hidden="true">
      {chars.map((c, i) => (
        <FighterRenderImg key={c} charId={c} size={size} delayMs={i < 2 ? 0 : (i - 1) * 150} />
      ))}
    </span>
  );
}

/** タイトル画面の壁画キャラ (中央が主役。並び順は左→右)。 */
export const FIGHTER_TITLE_KEY_CHARS = ["link", "pikachu", "mario", "kirby", "samus", "fox"] as const;

/**
 * キャラセレクト先読み用 (壁画の6人以外をファイルの小さい順に8人)。
 * steve 94KB / littlemac 210KB / kazuya 225KB / yoshi 233KB /
 * joker 247KB / marth 256KB / falcon 272KB / chrom 282KB (b64)。
 * 合計約1.8MB をアイドル時に1人ずつ。これで14/20人の顔が即出る。
 */
export const FIGHTER_PREFETCH_CHARS = [
  "steve", "littlemac", "kazuya", "yoshi", "joker", "marth", "falcon", "chrom",
] as const;

// 壁画の各キャラの大きさ・重なり・上下ずらし (中央のマリオが最大)。
// 奥の2人は少し暗く小さくして前後感を出す (back)。
const MURAL_LAYOUT = [
  { width: "23%", marginLeft: "0%", translateY: "7%", z: 1, delay: 600, back: true },
  { width: "20%", marginLeft: "-6%", translateY: "11%", z: 3, delay: 0, back: false },
  { width: "29%", marginLeft: "-5%", translateY: "0%", z: 5, delay: 0, back: false },
  { width: "20%", marginLeft: "-6%", translateY: "13%", z: 4, delay: 150, back: false },
  { width: "23%", marginLeft: "-6%", translateY: "5%", z: 2, delay: 300, back: false },
  { width: "21%", marginLeft: "-6%", translateY: "9%", z: 1, delay: 450, back: true },
] as const;

function FighterMuralChar({ charId, layout }: { charId: string; layout: (typeof MURAL_LAYOUT)[number] }) {
  const src = useFighterRenderSrc(charId, layout.delay);
  return (
    <span
      className="relative block shrink-0 self-end"
      style={{ width: layout.width, marginLeft: layout.marginLeft, zIndex: layout.z, transform: `translateY(${layout.translateY})` }}
    >
      {/* 足元の影 (地面に立って見せる) */}
      <span
        aria-hidden="true"
        className="absolute bottom-[1%] left-[12%] right-[12%] block h-[7%] rounded-[50%]"
        style={{ background: "radial-gradient(50% 50% at 50% 50%, rgba(0,0,0,0.42), transparent 70%)" }}
      />
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          className="ft-mural-char relative block h-auto w-full object-contain"
          style={{
            filter: layout.back
              ? "brightness(0.88) saturate(0.85) drop-shadow(0 8px 10px rgba(0,0,0,0.30))"
              : "drop-shadow(0 12px 16px rgba(0,0,0,0.40))",
          }}
        />
      ) : (
        // 読み込み前も高さを確保してレイアウトをずらさない。
        <span className="block aspect-square w-full" />
      )}
    </span>
  );
}

/**
 * 本家タイトルの壁画 (ファイターが横一列に並ぶ絵) の再現。
 * ゆっくり横に流れる動きは親側の .ft-mural-pan が付ける。
 */
export function FighterMural({ chars }: { chars: readonly string[] }) {
  return (
    <span className="flex items-end justify-center" aria-hidden="true">
      {chars.map((c, i) => (
        <FighterMuralChar key={c} charId={c} layout={MURAL_LAYOUT[i % MURAL_LAYOUT.length]} />
      ))}
    </span>
  );
}

/** メニュータイルの右側に大きく出すキャラ絵 (壁画で読んだ分は即表示)。 */
export function FighterTileChar({ charId }: { charId: string }) {
  const src = useFighterRenderSrc(charId, 0);
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      decoding="async"
      aria-hidden="true"
      className="ft-tile-char pointer-events-none absolute -right-3 bottom-0 h-[118%] w-auto max-w-[58%] object-contain object-bottom"
      style={{ filter: "drop-shadow(0 10px 14px rgba(0,0,0,0.45))" }}
    />
  );
}

/**
 * スマブラのエンブレム (本家のスマブラマーク)。
 * 円盤を、中心から左上にずれた十字の抜きで4分割した形。
 */
export function FighterSmashEmblem({ size, color = "#ffffff", opacity = 0.85 }: { size: number; color?: string; opacity?: number }) {
  const maskId = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="shrink-0">
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width="100" height="100" fill="#ffffff" />
          <rect x="35" y="0" width="11" height="100" fill="#000000" />
          <rect x="0" y="35" width="100" height="11" fill="#000000" />
        </mask>
      </defs>
      <circle cx="50" cy="50" r="47" fill={color} fillOpacity={opacity} mask={`url(#${maskId})`} />
    </svg>
  );
}
