const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/wav"]);
const DOCUMENT_TYPES = new Set(["text/plain", "application/pdf", "application/zip"]);
const DANGEROUS_EXTENSIONS = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "html", "htm", "svg", "exe", "bat", "cmd", "sh", "php", "jar"]);
const EXTENSIONS_BY_MIME: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "video/mp4": ["mp4"],
  "video/webm": ["webm"],
  "video/quicktime": ["mov"],
  "audio/mpeg": ["mp3"],
  "audio/mp4": ["m4a"],
  "audio/webm": ["webm"],
  "audio/ogg": ["ogg"],
  "audio/wav": ["wav"],
  "text/plain": ["txt"],
  "application/pdf": ["pdf"],
  "application/zip": ["zip"],
};

/**
 * 先頭バイト (マジックナンバー) が申告 MIME と一致するか確認する。
 * MIME・拡張子はクライアント申告のため、HTML 等の中身を .png と偽って
 * 通すことができた (INPUT #8)。対象は画像・動画コンテナのみ
 * (PNG/JPEG/GIF/WebP/MP4/WebM) だったが、2026-12-10 連続スイープ 0941 #9 で
 * MP3・PDF・ZIP のマジックチェックも追加した。2026-12-10 連続スイープ 1741 #8 で
 * m4a・ogg・wav のマジックチェックも追加した。txt はマジックがないため未対応
 * (対象外のまま)。
 * MP4 は ftyp ボックスが先頭 (offset 4、稀に wide ボックスの後の 8) にある。
 * MP3 は ID3 タグ付き (先頭 "ID3") か MPEG Layer III フレーム同期
 * (0xFF 0xFB / 0xF3 / 0xF2)。PDF は先頭 "%PDF"。ZIP は "PK\x03\x04" のみ
 * (空 ZIP の "PK\x05\x06" はアップロードされる ZIP として想定しない)。
 */
async function matchesMagicBytes(file: File | Blob, mimeType: string): Promise<boolean> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch {
    return false; // 読めないものは通さない (fail-closed)
  }
  const ascii = (off: number, len: number) =>
    String.fromCharCode(...head.subarray(off, off + len));
  const starts = (sig: number[]) => sig.every((b, i) => head[i] === b);
  switch (mimeType) {
    case "image/png":
      return head.length >= 8 && starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return head.length >= 3 && starts([0xff, 0xd8, 0xff]);
    case "image/gif":
      return head.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a");
    case "image/webp":
      return head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP";
    case "video/mp4":
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "video/quicktime":
      // 2026-12-11 連続スイープ 0141 #11: .mov は MP4 と同じ QuickTime
      // コンテナ (ftyp ボックスが offset 4、稀に wide の後の 8)。従来は
      // default: return true に落ち、HTML を .mov に改名した偽装が素通りした。
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "video/webm":
    case "audio/webm":
      // WebM は EBML ヘッダ (録音の音声 webm も同じコンテナ)。
      return head.length >= 4 && starts([0x1a, 0x45, 0xdf, 0xa3]);
    case "audio/mpeg":
      // MP3: ID3 タグ付きか、MPEG Layer III フレーム同期。
      // 0xFF 0xFB = MPEG1 L3、0xFF 0xF3 = MPEG2 L3、0xFF 0xF2 = MPEG2.5 L3。
      // L1/L2 の同期 (0xFF 0xF9 / 0xFA) は mp3 として認めない。
      return (
        head.length >= 3 &&
        (ascii(0, 3) === "ID3" ||
          (head[0] === 0xff && (head[1] === 0xfb || head[1] === 0xf3 || head[1] === 0xf2)))
      );
    case "application/pdf":
      return head.length >= 5 && ascii(0, 5) === "%PDF-";
    case "application/zip":
      return head.length >= 4 && starts([0x50, 0x4b, 0x03, 0x04]);
    case "audio/mp4":
      // m4a は MP4 コンテナ (ftyp ボックスが offset 4、稀に wide の後の 8)。
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "audio/ogg":
      // OggS キャプチャパターンが先頭。
      return head.length >= 4 && ascii(0, 4) === "OggS";
    case "audio/wav":
      // RIFF ヘッダ + offset 8 の WAVE フォームタイプ。
      return head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE";
    default:
      return true;
  }
}

export async function validateUploadFile(file: File | Blob, originalName: string, mimeType: string, folder: string) {
  const ext = originalName.includes(".") ? originalName.split(".").pop()?.toLowerCase() || "" : "";
  const allowed = new Set([...IMAGE_TYPES, ...VIDEO_TYPES, ...AUDIO_TYPES, ...DOCUMENT_TYPES]);
  if (!mimeType || !allowed.has(mimeType)) return { ok: false as const, error: "この種類のファイルはアップロードできません" };
  if (!ext || DANGEROUS_EXTENSIONS.has(ext)) return { ok: false as const, error: "危険な拡張子のファイルはアップロードできません" };
  if (!(EXTENSIONS_BY_MIME[mimeType] || []).includes(ext)) return { ok: false as const, error: "ファイル形式と拡張子が一致しません" };
  // 投稿とDMは動画・音声・PDF・ZIPなどの添付を許可する。
  // プロフィール画像/チャンネル画像/カスタム絵文字/サーバーアイコンだけ画像に限定する。
  if (["avatars", "channels", "emojis", "servers"].includes(folder) && !mimeType.startsWith("image/")) {
    return { ok: false as const, error: "この場所には画像のみアップロードできます" };
  }
  if (!(await matchesMagicBytes(file, mimeType))) {
    return { ok: false as const, error: "ファイルの中身と形式が一致しません" };
  }
  return { ok: true as const, ext };
}
