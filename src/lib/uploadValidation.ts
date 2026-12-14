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


// 2026-12-14 連続スイープ 0941 #3: 画像寸法・フレーム数上限 (ピクセル爆弾対策)。
// 従来はマジックバイト＋拡張子のみで、25MB 以内の高圧縮な巨大寸法画像
// (例: 65535x65535 JPEG、多フレーム GIF) がそのまま ImageKit へ保存され、
// 閲覧者全員のブラウザに巨大デコードを強いた。ヘッダだけから寸法と
// フレーム数を読み、1フレーム 40MP・1000フレーム・合計 200MP を超える
// ものは拒否する (通常の写真 40MP 級・アニメ GIF は通る範囲)。
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_IMAGE_FRAMES = 1000;
export const MAX_IMAGE_TOTAL_PIXELS = 200_000_000;

export type ImageDimensions = { width: number; height: number; frames: number };

function u16le(b: Uint8Array, o: number): number { return b[o] | (b[o + 1] << 8); }
function u24le(b: Uint8Array, o: number): number { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function u32le(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function u16be(b: Uint8Array, o: number): number { return (b[o] << 8) | b[o + 1]; }
function u32be(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function asciiAt(b: Uint8Array, o: number, len: number): string {
  return String.fromCharCode(...b.subarray(o, o + len));
}

/** GIF のサブブロック列を読み飛ばし、終端の次位置を返す (読めなければ -1)。 */
function skipGifSubBlocks(b: Uint8Array, pos: number): number {
  for (;;) {
    if (pos >= b.length) return -1;
    const len = b[pos];
    pos += 1;
    if (len === 0) return pos;
    pos += len;
    if (pos > b.length) return -1;
  }
}

/**
 * 画像ヘッダから寸法・フレーム数を読む (デコードはしない)。
 * 形式が壊れていて読めない場合は null (呼び出し側で拒否する)。
 */
export function parseImageDimensions(bytes: Uint8Array, mimeType: string): ImageDimensions | null {
  const b = bytes;
  switch (mimeType) {
    case "image/png": {
      // IHDR が先頭チャンク: 幅・高さは BE32 (offset 16 / 20)。
      if (b.length < 24 || asciiAt(b, 12, 4) !== "IHDR") return null;
      const width = u32be(b, 16);
      const height = u32be(b, 20);
      // APNG の acTL (IDAT より前) があればフレーム数を読む。
      let frames = 1;
      let pos = 8;
      for (let i = 0; i < 64 && pos + 8 <= b.length; i += 1) {
        const len = u32be(b, pos);
        const type = asciiAt(b, pos + 4, 4);
        if (type === "acTL" && pos + 12 <= b.length) frames = u32be(b, pos + 8);
        if (type === "IDAT" || type === "IEND") break;
        if (len > b.length) break;
        pos += 12 + len;
      }
      return { width, height, frames: Math.max(1, frames) };
    }
    case "image/gif": {
      if (b.length < 13) return null;
      const width = u16le(b, 6);
      const height = u16le(b, 8);
      const packed = b[10];
      let pos = 13;
      if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1));
      let frames = 0;
      while (pos < b.length) {
        const marker = b[pos];
        if (marker === 0x3b) break; // trailer
        if (marker === 0x21) {
          // 拡張ブロック: ラベル 1 バイト + サブブロック列。
          pos = skipGifSubBlocks(b, pos + 2);
          if (pos === -1) break;
          continue;
        }
        if (marker === 0x2c) {
          // 画像記述子: 9 バイト + 任意のローカルカラーテーブル +
          // LZW 最小コードサイズ 1 バイト + サブブロック列。
          if (pos + 10 > b.length) break;
          frames += 1;
          if (frames > MAX_IMAGE_FRAMES) break;
          const imgPacked = b[pos + 9];
          pos += 10;
          if (imgPacked & 0x80) pos += 3 * (1 << ((imgPacked & 0x07) + 1));
          pos += 1;
          pos = skipGifSubBlocks(b, pos);
          if (pos === -1) break;
          continue;
        }
        break; // 不明ブロック: ここまでのフレーム数で判定する
      }
      return { width, height, frames: Math.max(1, frames) };
    }
    case "image/jpeg": {
      // マーカー列を辿り SOF (C0-CF のうち C4/C8/CC 以外) の寸法を読む。
      let pos = 2;
      for (let i = 0; i < 10000 && pos + 4 <= b.length; i += 1) {
        if (b[pos] !== 0xff) return null;
        let marker = b[pos + 1];
        while (marker === 0xff && pos + 2 < b.length) { pos += 1; marker = b[pos + 1]; }
        if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS まで SOF 無し
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }
        const len = u16be(b, pos + 2);
        if (len < 2) return null;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          if (pos + 9 > b.length) return null;
          return { width: u16be(b, pos + 7), height: u16be(b, pos + 5), frames: 1 };
        }
        pos += 2 + len;
      }
      return null;
    }
    case "image/webp": {
      if (b.length < 21) return null;
      const chunk = asciiAt(b, 12, 4);
      if (chunk === "VP8X") {
        if (b.length < 30) return null;
        const width = u24le(b, 24) + 1;
        const height = u24le(b, 27) + 1;
        let frames = 1;
        if (b[20] & 0x02) {
          // アニメーション: ANMF チャンク数を数える。
          frames = 0;
          let pos = 12;
          while (pos + 8 <= b.length) {
            const type = asciiAt(b, pos, 4);
            const len = u32le(b, pos + 4);
            if (type === "ANMF") {
              frames += 1;
              if (frames > MAX_IMAGE_FRAMES) break;
            }
            if (len > b.length) break;
            pos += 8 + len + (len % 2);
          }
          frames = Math.max(1, frames);
        }
        return { width, height, frames };
      }
      if (chunk === "VP8 ") {
        // フレームタグ 3 バイト + マジック 9d 01 2a + 14bit 寸法 x2。
        if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
        return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, frames: 1 };
      }
      if (chunk === "VP8L") {
        if (b.length < 25 || b[20] !== 0x2f) return null;
        const bits = u32le(b, 21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, frames: 1 };
      }
      return null;
    }
    default:
      return null;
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
  // #3: 画像は寸法・フレーム数上限も確認する (ピクセル爆弾対策)。
  // ルート側で画像 25MB 上限を通った後なので、全体読みでも上限内。
  // 念のため巨大 Blob は読まずに拒否する。
  if (IMAGE_TYPES.has(mimeType)) {
    if (file.size > 64 * 1024 * 1024) {
      return { ok: false as const, error: "ファイルが大きすぎます" };
    }
    let dims: ImageDimensions | null = null;
    try {
      dims = parseImageDimensions(new Uint8Array(await file.arrayBuffer()), mimeType);
    } catch {
      dims = null;
    }
    if (!dims || dims.width <= 0 || dims.height <= 0) {
      return { ok: false as const, error: "画像の寸法を確認できませんでした" };
    }
    const pixels = dims.width * dims.height;
    if (
      pixels > MAX_IMAGE_PIXELS ||
      dims.frames > MAX_IMAGE_FRAMES ||
      pixels * dims.frames > MAX_IMAGE_TOTAL_PIXELS
    ) {
      return {
        ok: false as const,
        error: "画像の寸法が大きすぎます(4000万ピクセル・1000フレームまで)",
      };
    }
  }
  return { ok: true as const, ext };
}
