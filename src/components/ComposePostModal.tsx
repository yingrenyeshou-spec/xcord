"use client";
// モバイルの丸い投稿FAB(+ボタン)から開くモーダル。
// 以前は /home#compose に遷移して「ホーム最上部の入力欄までスクロール→フォーカス」
// させる方式だったが、既に /home にいる場合はNext.jsのクライアント遷移が同一ページ内
// ハッシュ変更で完結してしまい、mount専用のuseEffectが再実行されず「何も起きない」
// バグの原因になっていた。
// → FABはページ遷移をせず、この共通モーダルを直接開く方式にする(ページに依存しない)。
import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import dynamic from "next/dynamic";

// PERF-1207-A: PostComposer (MentionInput・GifPicker・PollComposer 等を含む
// 重い投稿フォーム) はモーダルを開くまで読まない。従来は静的 import のため
// (main) レイアウトの共有チャンクに入り、全ページの初期 JS を押し上げていた。
// モーダルは app:compose-open でのみ開くので、開いた瞬間の遅延読み込みで十分。
const PostComposer = dynamic(() => import("./PostComposer"), { ssr: false });

export default function ComposePostModal() {
  const [open, setOpen] = useState(false);
  const [composerBusy, setComposerBusy] = useState(false);
  const composerBusyRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const handleComposerBusyChange = useCallback((busy: boolean) => {
    composerBusyRef.current = busy;
    setComposerBusy(busy);
  }, []);
  // 2026-12-13 日次 #11: 閉じる前にコンポーザーの自動下書きを即時保存
  // する。保存できないときだけ確認を出す (従来は8秒未満の書きかけが
  // 無確認で消えていた)。
  const flushDraftRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerFlushDraft = useCallback((fn: (() => Promise<boolean>) | null) => {
    flushDraftRef.current = fn;
  }, []);
  const closingRef = useRef(false);
  const requestClose = useCallback(async () => {
    if (closingRef.current) return;
    // 送信・添付アップロード中は閉じない。flush に失敗した場合の
    // 「破棄して閉じる」確認で送信中データを失う経路も塞ぐ。
    if (composerBusyRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "送信・アップロード中です。完了後に閉じてください", kind: "discord" } }));
      return;
    }
    closingRef.current = true;
    try {
      const flush = flushDraftRef.current;
      if (flush) {
        const saved = await flush().catch(() => false);
        if (!saved && !window.confirm("入力中の内容を下書きに保存できませんでした。閉じると消えます。閉じますか？")) return;
      }
      if (composerBusyRef.current) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "送信・アップロード中です。完了後に閉じてください", kind: "discord" } }));
        return;
      }
      setOpen(false);
    } finally {
      closingRef.current = false;
    }
  }, []);

  useEffect(() => {
    const openHandler = () => setOpen(true);
    window.addEventListener("app:compose-open", openHandler);
    return () => window.removeEventListener("app:compose-open", openHandler);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void requestClose();
      // フォーカストラップ: Tab でモーダル外 (背景) へ抜けないようにする。
      if (e.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    // 背景スクロールを止める (モーダル表示中に裏のタイムラインが動かない)。
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // 開いた直後にテキストエリアへフォーカスする。PERF-1207-A: PostComposer
    // が遅延読み込みのため、初回はチャンク取得が 50ms を超えることがある。
    // テキストエリアが現れるまで短く再試行する (最大 1 秒、フォーカス成功で停止)。
    const focusNow = () => {
      const ta = panelRef.current?.querySelector("textarea");
      if (ta) { ta.focus(); return true; }
      return false;
    };
    const t = window.setTimeout(focusNow, 50);
    const iv = window.setInterval(() => { if (focusNow()) window.clearInterval(iv); }, 100);
    const stop = window.setTimeout(() => window.clearInterval(iv), 1000);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      window.clearTimeout(t);
      window.clearInterval(iv);
      window.clearTimeout(stop);
    };
  }, [open, requestClose]);

  if (!open) return null;

  return (
    <div
      // 画像・投票・スレッド追加分でパネルが画面より高くなっても投稿ボタンへ
      // 届くよう、オーバーレイ自体をスクロール可能にする (従来は上限も
      // スクロールもなく上下が切れて操作できなかった)。パネル側に
      // overflow を付けると GIF/下書き等のポップオーバーが切れるため付けない。
      className="modal-overlay fixed inset-0 flex items-start justify-center z-[70] p-0 md:p-4 md:pt-[8vh] overflow-y-auto overscroll-contain"
      onClick={() => void requestClose()}
    >
      <div
        ref={panelRef}
        // mt-auto: 内容が画面より低いときはモバイルで下寄せ (ボトムシート)、
        // 高いときは auto マージンが 0 になり上端からスクロールできる。
        className="modal-panel card w-full md:max-w-lg rounded-t-2xl md:rounded-2xl pb-safe animate-slide-up md:animate-fade-in mt-auto md:mt-0 md:mb-4 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ドラッグハンドル (モバイルのみ) */}
        <div className="flex justify-center pt-3 pb-1 md:hidden">
          <div className="w-10 h-1 rounded-full bg-muted/40" />
        </div>
        <div className="flex items-center justify-between px-4 py-2">
          <h3 className="text-base font-bold tracking-tight">投稿する</h3>
          <button
            onClick={() => void requestClose()}
            disabled={composerBusy}
            className="text-muted hover:text-primary p-1.5 rounded-full hover:bg-tertiary transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="閉じる"
          >
            <X size={18} />
          </button>
        </div>
        <div className="border-t border-app">
          <PostComposer
            registerFlushDraft={registerFlushDraft}
            onBusyChange={handleComposerBusyChange}
            onPosted={(post, opts) => {
              // 2026-11-28 0341 #1: モーダルからの投稿もホームへ即時反映する。
              // 従来は onPosted={() => setOpen(false)} で投稿を捨てるだけだったため、
              // 投稿した本人のホームに自分の投稿がリロードまで出なかった。
              // ホームは app:post-created を購読して prependPost する。
              // 2026-12-06 日次 #11: スレッド追加の一部失敗時は閉じない
              // (残りの追加分と resumeThreadId がコンポーザーに残り、再試行
              // できる)。メイン投稿自体はホームへ先頭挿入する。
              if (post) window.dispatchEvent(new CustomEvent("app:post-created", { detail: { post } }));
              if (!opts?.partialFailure) setOpen(false);
            }}
          />
        </div>
      </div>
    </div>
  );
}