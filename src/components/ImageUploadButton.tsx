"use client";
import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Paperclip, FileText, Mic, X } from "lucide-react";
import { uploadAttachments, fileSignature } from "@/lib/upload";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { optimizedImageUrl } from "@/lib/imagekitUrl";

// 画像・動画・音声・ドキュメントを扱うアップロードボタン。
// (呼び出し側のprops名は images/setImages のままにして、既存の呼び出し箇所を変更せずに済むようにしている)
// P1-2: folder で ImageKit の格納先を出し分ける (既定 "posts"。DM は "dm"、
// チャンネルは "channels" を渡す。従来は全て "posts" に入っていた)。
// 動画の事前チェック結果 (メタデータ/警告) は onMeta / onVideoWarning で呼び出し側へ返す。
import { type AttachmentMeta } from "@/lib/videoLimits";

export default function ImageUploadButton({ images, setImages, max = 4, className = "", folder = "posts", videoLimits, onMeta, onVideoWarning, deferUpload, onFilesSelected, disabled = false, title, showPreview = true, signatureMap: sharedSignatureMap, onUploadingChange }: { images: string[]; setImages: Dispatch<SetStateAction<string[]>>; max?: number; className?: string; folder?: "posts" | "avatars" | "dm" | "channels" | "emojis" | "stories" | "servers"; videoLimits?: { maxSeconds: number; maxBytes: number }; onMeta?: (meta: AttachmentMeta[]) => void; onVideoWarning?: (warning: string) => void; /** D1: true のとき選んだ瞬間にアップロードせず、ファイルを呼び出し側へ渡すだけ（送信時にまとめて上げる）。 */ deferUpload?: boolean; onFilesSelected?: (files: File[]) => void; /** 2026-11-22 日次 #8: 投票作成中など、呼び出し側の都合で添付を禁じる。 */ disabled?: boolean; title?: string; /** 2026-11-23 日次 #7: false のときサムネイル列を描かない (PostComposer 本体が大きなプレビューを持つため 2 重表示になる)。 */ showPreview?: boolean; /** 2026-11-24 1941 #14: 呼び出し側と共有する署名→URL の対応表。渡されなければ内部のものを使う。同じファイルを2回選ぶ重複添付を弾く。 */ signatureMap?: Map<string, string> | null; /** 2026-12-12 連続スイープ 1941 #5: アップロード進行中を呼び出し側へ知らせる (送信・予約の無効化用)。 */ onUploadingChange?: (uploading: boolean) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uploadingRef = useRef(false);
  // 2026-11-24 1941 #14: このボタン経由で添付済みのファイル署名→URL。
  // 共有 Map が渡された場合はそちらを使い (ペースト経路と突き合わせる)、
  // なければボタン単体で重複を弾く。
  const internalSignatureMapRef = useRef<Map<string, string>>(new Map());
  const signatureMap = sharedSignatureMap ?? internalSignatureMapRef.current;
  // 2026-12-12 連続スイープ 1941 #10: 完了時の残り枠を最新状態から計算する
  // ため、現在の添付一覧を ref で追う (開始時の images は古いクロージャ)。
  const imagesRef = useRef(images);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);
  // 添付を外した URL の署名を対応表から消す (外してから選び直せるように)。
  const forgetUrls = (urls: string[]) => {
    for (const [sig, url] of Array.from(signatureMap.entries())) {
      if (urls.includes(url)) signatureMap.delete(sig);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) {
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    // 2026-11-28 0341 #7: アップロード中に選んだファイルは無言で捨てず、
    // input をリセットして知らせる (リセットしないと、同じファイルを
    // 選び直しても onChange が発火せず無反応になる)。
    if (uploadingRef.current) {
      if (inputRef.current) inputRef.current.value = "";
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "アップロード中です。完了後に再度お試しください", kind: "discord" } }));
      return;
    }
    // 2026-11-24 1941 #14: 同じファイルを2回選ぶ重複を弾く。署名は
    // name+size+lastModified (URL は毎回変わるため比較に使えない)。
    // 同じ選択の中の重複もここで落とす。
    const picked: File[] = [];
    const seenInBatch = new Set<string>();
    let dupCount = 0;
    for (const f of Array.from(files)) {
      const sig = fileSignature(f);
      if (signatureMap.has(sig) || seenInBatch.has(sig)) { dupCount++; continue; }
      seenInBatch.add(sig);
      picked.push(f);
    }
    if (picked.length === 0) {
      setError("このファイルは既に追加されています");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    // D1: 遅延モードではここではアップロードしない。呼び出し側が
    // プレビュー表示し、送信時に uploadAttachments でまとめて上げる。
    if (deferUpload && onFilesSelected) {
      // 遅延モードでは署名を登録しない (呼び出し側がステージングを管理し、
      // ここで登録すると外した後の選び直しを誤って弾くため)。
      // 2026-11-29 連続スイープ 1941 #10: 残り枠を超えた分は無言で捨てず件数を知らせる。
      const room = Math.max(0, max - images.length);
      const dropped = Math.max(0, picked.length - room);
      onFilesSelected(picked.slice(0, room));
      if (dropped > 0) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は${max}枚までです。${dropped}件は追加しませんでした`, kind: "discord" } }));
      }
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    uploadingRef.current = true;
    setLoading(true);
    onUploadingChange?.(true);
    setError(null);
    try {
      const { urls: uploaded, errors, meta, warnings, succeededFiles, dropped } = await uploadAttachments(picked, folder, max - images.length, videoLimits || {});
      if (warnings.length > 0) onVideoWarning?.(warnings[0]);
      // 2026-12-12 連続スイープ 1941 #10: 完了時の残り枠は ref の最新状態から
      // 計算する (ペースト／GIF 経路で先に枠が埋まっていた分を考慮する)。
      // 実際に残る URL だけを付け、メタ・署名登録も残った分だけにする。
      // 切り捨てられた URL の署名を登録しないため、同じファイルを選び直しても
      // 「既に追加されています」と誤って弾かれない (ペースト経路と同型)。
      const room = Math.max(0, max - imagesRef.current.length);
      const keptUrls = uploaded.slice(0, room);
      const keptMeta = meta.slice(0, room);
      const overflow = uploaded.length - keptUrls.length;
      if (keptMeta.length > 0) onMeta?.(keptMeta);
      // 2026-11-29 連続スイープ 1941 #10: 上限で切り捨てた分をトーストで知らせる。
      if (dropped > 0) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は${max}枚までです。${dropped}件は追加しませんでした`, kind: "discord" } }));
      }
      if (overflow > 0) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は${max}枚までです。${overflow}件は追加しませんでした`, kind: "discord" } }));
      }
      if (errors.length > 0) {
        // 実際のサーバー側エラー理由(ファイル形式不一致・サイズ超過・アップロード設定不備など)を
        // そのまま表示する。以前は理由を握りつぶして汎用メッセージのみ出していた。
        setError(errors[0]);
      } else if (uploaded.length === 0 && picked.length > 0) {
        setError("アップロードできませんでした(サイズやファイル形式を確認してください)");
      }
      if (keptUrls.length > 0) {
        // 成功して実際に残ったファイルだけ署名を登録する (失敗・切り捨て分は選び直せる)。
        succeededFiles.slice(0, keptUrls.length).forEach((f, i) => {
          const url = keptUrls[i];
          if (url) signatureMap.set(fileSignature(f), url);
        });
        setImages((current) => [...current, ...keptUrls].slice(0, max));
      }
      if (dupCount > 0 && keptUrls.length > 0) {
        setError("重複するファイルは追加しませんでした");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "アップロードに失敗しました");
    } finally {
      uploadingRef.current = false;
      setLoading(false);
      onUploadingChange?.(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*,audio/*,application/pdf,.pdf,application/zip,.zip"
        multiple
        hidden
        onChange={(e) => handleFiles(e.target.files)}
      />
      <button type="button" onClick={() => inputRef.current?.click()} disabled={disabled || loading || images.length >= max}
        className={`text-muted hover:accent transition-colors disabled:opacity-40 ${className}`} title={title || "ファイルを添付(画像・動画・音声・PDF・ZIPなど)"}>
        <Paperclip size={18} />
      </button>
      {showPreview && images.length > 0 && (
        <div className="flex gap-2 mt-2 flex-wrap">
          {images.map((url, i) => {
            const kind = getAttachmentKind(url);
            return (
              <div key={i} className="relative w-20 h-20">
                {kind === "image" && <img src={optimizedImageUrl(url, 160)} className="w-full h-full object-cover rounded-lg" alt="" />}
                {kind === "video" && <video src={url} className="w-full h-full object-cover rounded-lg bg-black" muted />}
                {kind === "audio" && (
                  <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                    <Mic size={18} />
                    <span className="text-[11px] text-muted truncate w-full text-center">{getAttachmentFileName(url)}</span>
                  </div>
                )}
                {kind === "file" && (
                  <div className="w-full h-full rounded-lg border border-app bg-tertiary/50 flex flex-col items-center justify-center gap-1 px-1">
                    <FileText size={18} />
                    <span className="text-[11px] text-muted truncate w-full text-center">{getAttachmentFileName(url)}</span>
                  </div>
                )}
                {/* 2026-12-15 連続スイープ 0341 #14: disabled 中 (送信中など) は
                    プレビューの削除も止める (削除しても送信済み内容には残るため)。 */}
                <button type="button" disabled={disabled} onClick={() => { forgetUrls([images[i]]); setImages((current) => current.filter((_, idx) => idx !== i)); }}
                  className="absolute -top-1.5 -right-1.5 bg-red-500 rounded-full p-0.5 text-white disabled:opacity-40">
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {loading && <span className="text-xs text-muted ml-2">アップロード中...</span>}
      {error && <span className="text-xs text-red-400 ml-2">{error}</span>}
    </div>
  );
}
