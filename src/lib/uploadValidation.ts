import { MAX_VIDEO_DIMENSION, MAX_VIDEO_PIXELS } from "./videoLimits";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "image/heic", "image/heif", "image/bmp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/x-matroska", "video/3gpp", "video/x-msvideo"]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/opus", "audio/wav", "audio/aac", "audio/flac", "audio/3gpp", "audio/aiff"]);
const DOCUMENT_TYPES = new Set(["text/plain", "application/pdf", "application/zip"]);
const DANGEROUS_EXTENSIONS = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "html", "htm", "svg", "exe", "bat", "cmd", "sh", "php", "jar"]);
const EXTENSIONS_BY_MIME: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "image/avif": ["avif"],
  "image/heic": ["heic"],
  "image/heif": ["heif"],
  "image/bmp": ["bmp"],
  "video/mp4": ["mp4", "m4v"],
  "video/webm": ["webm"],
  "video/quicktime": ["mov"],
  "video/x-matroska": ["mkv"],
  "video/3gpp": ["3gp", "3gpp"],
  "video/x-msvideo": ["avi"],
  "audio/mpeg": ["mp3"],
  "audio/mp4": ["m4a"],
  "audio/webm": ["webm"],
  "audio/ogg": ["ogg", "oga"],
  "audio/wav": ["wav"],
  "audio/aac": ["aac"],
  "audio/flac": ["flac"],
  "audio/opus": ["opus"],
  "audio/3gpp": ["3gp"],
  "audio/aiff": ["aiff", "aif"],
  "text/plain": ["txt"],
  "application/pdf": ["pdf"],
  "application/zip": ["zip"],
};

// 2026-12-15 ユーザー報告「この種類のファイルはアップロードできません。今ログ」:
// MediaRecorder の MIME は Chrome で "video/webm;codecs=vp9,opus"、
// Safari で "video/mp4;codecs=..." のように codecs パラメータ付きで来る。
// 従来は許可集合との完全一致で判定していたため、今ログの2秒動画 (と
// ボイスメッセージの "audio/webm;codecs=opus") が必ず弾かれていた。
// パラメータを落として素の MIME に正規化し、ブラウザ/OS が付ける
// 別名 (image/jpg、video/x-m4v、audio/x-m4a 等) も正式名へ寄せる。
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/x-ms-bmp": "image/bmp",
  "video/x-m4v": "video/mp4",
  "video/mov": "video/quicktime",
  "video/x-quicktime": "video/quicktime",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/mp3": "audio/mpeg",
  "audio/x-mp3": "audio/mpeg",
  "audio/x-flac": "audio/flac",
  "audio/x-aiff": "audio/aiff",
  "audio/aif": "audio/aiff",
  "audio/3gp": "audio/3gpp",
  "audio/x-3gpp": "audio/3gpp",
  "application/x-zip-compressed": "application/zip",
};

export function normalizeUploadMimeType(raw: string | null | undefined): string {
  const base = String(raw || "").split(";")[0].trim().toLowerCase();
  return MIME_ALIASES[base] || base;
}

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
    case "image/bmp":
      return head.length >= 2 && ascii(0, 2) === "BM";
    case "image/avif":
    case "image/heic":
    case "image/heif": {
      // ISOBMFF: ftyp の major brand で判定する。
      if (head.length < 12 || ascii(4, 4) !== "ftyp") return false;
      const brand = ascii(8, 4);
      // 2026-12-16 連続スイープ 0941 #14: アニメーション AVIF (avis) や
      // HEIC シーケンス (heis/heim/msf1) はフレーム数を数えられず総
      // ピクセル上限を迂回できるため拒否する (静止画のみ許可)。
      if (mimeType === "image/avif") return brand === "avif";
      if (mimeType === "image/heic") return ["heic", "heix", "hevc"].includes(brand);
      return ["mif1", "mif2", "heic", "heix"].includes(brand);
    }
    case "video/mp4":
    case "video/3gpp":
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "video/x-msvideo":
      return head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "AVI ";
    case "video/quicktime":
      // 2026-12-11 連続スイープ 0141 #11: .mov は MP4 と同じ QuickTime
      // コンテナ (ftyp ボックスが offset 4、稀に wide の後の 8)。従来は
      // default: return true に落ち、HTML を .mov に改名した偽装が素通りした。
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "video/webm":
    case "video/x-matroska":
    case "audio/webm":
      // WebM は EBML ヘッダ (録音の音声 webm も同じコンテナ)。
      return head.length >= 4 && starts([0x1a, 0x45, 0xdf, 0xa3]);
    case "audio/mpeg":
      // MP3: ID3 / APEv2 タグ付きか、MPEG Layer III フレーム同期。
      // 2026-12-17 ユーザー報告「mp3とかdmとかで送れない」: 従来は
      // 0xFFFB / 0xFFF3 / 0xFFF2 しか認めず、CRC無し (保護ビット=1) の
      // 0xFFFA (MPEG1 L3) / 0xFFE3 (MPEG2.5 L3) 等、ID3の無い普通の
      // mp3 が「中身と形式が一致しません」で弾かれていた。
      // フレームヘッダ第2バイトは 111(同期) VV(版) LL(層) P(保護)。
      // Layer III は LL=01。版・保護ビットは問わない。
      return (
        head.length >= 3 &&
        (ascii(0, 3) === "ID3" ||
          (head.length >= 8 && ascii(0, 8) === "APETAGEX") ||
          (head[0] === 0xff && (head[1] & 0xe6) === 0xe2))
      );
    case "application/pdf":
      return head.length >= 5 && ascii(0, 5) === "%PDF-";
    case "application/zip":
      return head.length >= 4 && starts([0x50, 0x4b, 0x03, 0x04]);
    case "audio/mp4":
    case "audio/3gpp":
      // m4a / 3gp 音声は MP4 コンテナ (ftyp ボックスが offset 4、稀に wide の後の 8)。
      return head.length >= 8 && (ascii(4, 4) === "ftyp" || ascii(8, 4) === "ftyp");
    case "audio/ogg":
    case "audio/opus":
      // OggS キャプチャパターンが先頭 (.opus も Ogg コンテナ)。
      return head.length >= 4 && ascii(0, 4) === "OggS";
    case "audio/flac":
      // ID3タグを前置したFLACも実在する。
      return head.length >= 4 && (ascii(0, 4) === "fLaC" || ascii(0, 3) === "ID3");
    case "audio/aiff":
      return head.length >= 12 && ascii(0, 4) === "FORM" && (ascii(8, 4) === "AIFF" || ascii(8, 4) === "AIFC");
    case "audio/aac":
      // ADTS 同期 (0xFFF) か ID3 タグ。
      return head.length >= 3 && (ascii(0, 3) === "ID3" || (head[0] === 0xff && (head[1] & 0xf6) === 0xf0));
    case "audio/wav":
      // RIFF / RF64 (4GB超用) / RIFX ヘッダ + offset 8 の WAVE。
      return head.length >= 12 && ["RIFF", "RF64", "RIFX"].includes(ascii(0, 4)) && ascii(8, 4) === "WAVE";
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

/** WebP の VP8 /VP8L フレーム本文 (data から len バイト) の寸法を読む。 */
function parseWebpFrameDimensions(
  b: Uint8Array,
  type: string,
  data: number,
  len: number,
): { width: number; height: number } | null {
  if (type === "VP8 ") {
    // フレームタグ 3 バイト + マジック 9d 01 2a + 14bit 寸法 x2。
    if (len < 10 || b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a) return null;
    return { width: u16le(b, data + 6) & 0x3fff, height: u16le(b, data + 8) & 0x3fff };
  }
  if (type === "VP8L") {
    if (len < 5 || b[data] !== 0x2f) return null;
    const bits = u32le(b, data + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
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
      let width = u32be(b, 16);
      let height = u32be(b, 20);
      // APNG の acTL (IDAT より前) があればフレーム数を読む。
      // 2026-12-15 連続スイープ 0141 #4: 従来は先頭 64 チャンクまでしか
      // 走査せず、ancillary チャンクを 65 個置くと acTL が見えず
      // frames=1 判定で寸法上限を迂回できた。IDAT/IEND まで全走査する
      // (チャンク境界を辿るだけなので本文サイズに比例する程度)。
      // fcTL のサブフレーム寸法 (幅・高さ BE32) も判定対象に含める:
      // 仕様上はキャンバス以下だが、細工でキャンバス超の fcTL を持つ
      // APNG のデコード負荷を IHDR だけで見積もらない。
      let frames = 1;
      let pos = 8;
      while (pos + 8 <= b.length) {
        const len = u32be(b, pos);
        const type = asciiAt(b, pos + 4, 4);
        if (type === "acTL" && len >= 4 && pos + 12 <= b.length) frames = u32be(b, pos + 8);
        if (type === "fcTL" && len >= 12 && pos + 20 <= b.length) {
          width = Math.max(width, u32be(b, pos + 12));
          height = Math.max(height, u32be(b, pos + 16));
        }
        if (type === "IDAT" || type === "IEND") break;
        // 次チャンク開始位置がバッファ外ならここで止める (len 溢れ含む)。
        if (len > b.length - pos - 12) break;
        pos += 12 + len;
      }
      return { width, height, frames: Math.max(1, frames) };
    }
    case "image/gif": {
      if (b.length < 13) return null;
      let width = u16le(b, 6);
      let height = u16le(b, 8);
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
          // #4: 画像記述子のサブフレーム寸法 (幅・高さ u16le) も判定する。
          // 論理画面寸法より大きいフレームを細工されても見逃さない。
          width = Math.max(width, u16le(b, pos + 5));
          height = Math.max(height, u16le(b, pos + 7));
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
        let width = u24le(b, 24) + 1;
        let height = u24le(b, 27) + 1;
        let frames = 1;
        const animated = (b[20] & 0x02) !== 0;
        if (animated) frames = 0;
        // #4: ANMF のサブフレーム寸法と、VP8/VP8L 実フレーム寸法も
        // 判定する (キャンバス寸法だけでは細工フレームを見逃す)。
        // ANMF 本文: X/Y/幅-1/高さ-1 各 24bit + 持続 24bit + フラグ 1B
        // の後に VP8 /VP8L/ALPH サブチャンクが続く。
        let pos = 12;
        while (pos + 8 <= b.length) {
          const type = asciiAt(b, pos, 4);
          const len = u32le(b, pos + 4);
          if (len > b.length - pos - 8) break;
          const data = pos + 8;
          const end = data + len;
          if (type === "ANMF") {
            frames += 1;
            if (len >= 12) {
              width = Math.max(width, u24le(b, data + 6) + 1);
              height = Math.max(height, u24le(b, data + 9) + 1);
            }
            // サブチャンク (ALPH の次に VP8 /VP8L が来ることがある)。
            let sub = data + 16;
            while (sub + 8 <= end) {
              const subType = asciiAt(b, sub, 4);
              const subLen = u32le(b, sub + 4);
              if (subLen > end - sub - 8) break;
              const d = subType === "VP8 " || subType === "VP8L"
                ? parseWebpFrameDimensions(b, subType, sub + 8, subLen)
                : null;
              if (d) {
                width = Math.max(width, d.width);
                height = Math.max(height, d.height);
              }
              sub += 8 + subLen + (subLen % 2);
            }
            if (frames > MAX_IMAGE_FRAMES) break;
          } else if (type === "VP8 " || type === "VP8L") {
            const d = parseWebpFrameDimensions(b, type, data, len);
            if (d) {
              width = Math.max(width, d.width);
              height = Math.max(height, d.height);
            }
          }
          pos += 8 + len + (len % 2);
        }
        return { width, height, frames: Math.max(1, frames) };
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
    case "image/bmp": {
      // BITMAPINFOHEADER: 幅・高さは int32le (offset 18 / 22、高さは負で上下反転)。
      if (b.length < 26) return null;
      const w = u32le(b, 18) | 0;
      const h = u32le(b, 22) | 0;
      return { width: Math.abs(w), height: Math.abs(h), frames: 1 };
    }
    case "image/avif":
    case "image/heic":
    case "image/heif": {
      // meta>iprp>ipco>ispe の寸法 (version/flags 4B の後に幅・高さ BE32)。
      // 寸法上限の見積もり用途なので "ispe" の出現位置から読み最大を取る。
      let width = 0;
      let height = 0;
      for (let i = 4; i + 16 <= b.length; i += 1) {
        if (asciiAt(b, i, 4) !== "ispe") continue;
        const w = u32be(b, i + 8);
        const h = u32be(b, i + 12);
        if (w > 0 && h > 0 && w < 100000 && h < 100000 && w * h > width * height) {
          width = w;
          height = h;
        }
      }
      return width > 0 ? { width, height, frames: 1 } : null;
    }
    default:
      return null;
  }
}

/**
 * 先頭バイトから画像 MIME を判定する (申告を信用しない)。
 * 2026-12-15 連続スイープ 0141 #14: AI 生成画像が Content-Type
 * 未検証のまま ImageKit へ保存されていたため、保存前検査に使う。
 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (asciiAt(b, 0, 6) === "GIF87a" || asciiAt(b, 0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && asciiAt(b, 0, 4) === "RIFF" && asciiAt(b, 8, 4) === "WEBP") return "image/webp";
  return null;
}

/**
 * 画像バイト列のマジック＋寸法・フレーム数上限を検査する (#14)。
 * declaredMime が画像 MIME として申告されていて実体と食い違う場合は
 * 不一致として弾く。申告が無い/画像以外なら実体の MIME を採用する。
 * 問題なければ実体の MIME、あれば null。
 */
export function checkImageBytes(bytes: Uint8Array, declaredMime?: string | null): string | null {
  const mime = sniffImageMime(bytes);
  if (!mime) return null;
  const declared = (declaredMime || "").split(";")[0].trim().toLowerCase().replace("image/jpg", "image/jpeg");
  if (IMAGE_TYPES.has(declared) && declared !== mime) return null;
  const dims = parseImageDimensions(bytes, mime);
  if (!dims || dims.width <= 0 || dims.height <= 0) return null;
  const pixels = dims.width * dims.height;
  if (pixels > MAX_IMAGE_PIXELS || dims.frames > MAX_IMAGE_FRAMES || pixels * dims.frames > MAX_IMAGE_TOTAL_PIXELS) {
    return null;
  }
  return mime;
}

// 2026-12-15 連続スイープ 0141 #16: 動画解像度のサーバーヘッダ検査。
// クライアント事前チェック (videoLimits.ts) は直接 API を叩けば迂回
// できるため、MP4/MOV はボックス構造 (moov>trak>tkhd / stsd)、
// WebM は EBML (Tracks>TrackEntry>Video>PixelWidth/Height) から
// 寸法を読み、4K 上限 (MAX_VIDEO_PIXELS / MAX_VIDEO_DIMENSION) を
// 超えるものを弾く。寸法が読めない動画は画像寸法検査と同じく
// fail-closed で拒否する。

export type VideoDimensions = { width: number; height: number };

const VIDEO_SAMPLE_ENTRIES = new Set([
  "avc1", "avc3", "hev1", "hvc1", "mp4v", "vp08", "vp09", "av01",
  "jpeg", "png ", "s263", "h263", "encv", "apcn", "apch", "apcs", "apco", "ap4h",
]);

async function readSlice(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** MP4/MOV: ボックスを辿り tkhd (末尾の 16.16 固定小数点幅・高さ) と
 *  stsd の視覚サンプルエントリ寸法の最大を返す。mdat 本文は読まない。 */
async function readMp4VideoDimensions(file: Blob): Promise<VideoDimensions | null> {
  let best: VideoDimensions | null = null;
  const note = (width: number, height: number) => {
    if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) {
      best = { width, height };
    }
  };
  // [start, end) のボックス列を走査する。iterations で暴走を止める。
  const walk = async (start: number, end: number, depth: number, budget: { n: number }): Promise<void> => {
    let pos = start;
    while (pos + 8 <= end && budget.n > 0) {
      budget.n -= 1;
      const head = await readSlice(file, pos, Math.min(pos + 16, end));
      if (head.length < 8) return;
      const size32 = u32be(head, 0);
      const type = asciiAt(head, 4, 4);
      let header = 8;
      let boxEnd: number;
      if (size32 === 1) {
        if (head.length < 16) return;
        const big = Number((BigInt(u32be(head, 8)) << BigInt(32)) | BigInt(u32be(head, 12)));
        if (!Number.isSafeInteger(big) || big < 16) return;
        header = 16;
        boxEnd = pos + big;
      } else if (size32 === 0) {
        boxEnd = end;
      } else if (size32 < 8) {
        return;
      } else {
        boxEnd = pos + size32;
      }
      const contentEnd = Math.min(boxEnd, end);
      if (type === "tkhd" && contentEnd - pos >= 8) {
        // tkhd の最後の 8 バイトが幅・高さ (16.16 固定小数点)。
        const tail = await readSlice(file, contentEnd - 8, contentEnd);
        if (tail.length === 8) note(Math.round(u32be(tail, 0) / 65536), Math.round(u32be(tail, 4) / 65536));
      } else if (type === "stsd") {
        // version/flags + entry_count の後にサンプルエントリが並ぶ。
        // 視覚エントリは先頭から 32 バイト目に幅・高さ (u16be)。
        const body = await readSlice(file, pos + header, Math.min(contentEnd, pos + header + 4096));
        if (body.length >= 8) {
          const count = u32be(body, 4);
          let p = 8;
          for (let i = 0; i < count && p + 36 <= body.length; i += 1) {
            const entrySize = u32be(body, p);
            if (entrySize < 36) break;
            // 音声エントリの同位置はサンプルレート等で寸法ではないため、
            // 既知の映像サンプルエントリ名のときだけ寸法として読む。
            const entryType = asciiAt(body, p + 4, 4);
            if (VIDEO_SAMPLE_ENTRIES.has(entryType)) {
              note(u16be(body, p + 32), u16be(body, p + 34));
            }
            p += entrySize;
          }
        }
      } else if (depth < 6 && ["moov", "trak", "mdia", "minf", "stbl"].includes(type)) {
        await walk(pos + header, contentEnd, depth + 1, budget);
      }
      if (boxEnd <= pos || boxEnd >= end) return;
      pos = boxEnd;
    }
  };
  try {
    await walk(0, file.size, 0, { n: 10000 });
  } catch {
    return null;
  }
  return best;
}

/** WebM: EBML 要素を辿り PixelWidth/PixelHeight (と Display*) を読む。 */
export function parseWebmVideoDimensions(bytes: Uint8Array): VideoDimensions | null {
  const b = bytes;
  // EBML ID / サイズの可変長整数。ID はマーカー込み、サイズは除去。
  const readVint = (pos: number, keepMarker: boolean): { value: number; length: number } | null => {
    if (pos >= b.length) return null;
    const first = b[pos];
    if (first === 0) return null;
    let length = 1;
    let mask = 0x80;
    while (length <= 8 && !(first & mask)) {
      length += 1;
      mask >>= 1;
    }
    if (length > 8 || pos + length > b.length) return null;
    let value = keepMarker ? first : first & (mask - 1);
    for (let i = 1; i < length; i += 1) value = value * 256 + b[pos + i];
    return { value, length };
  };
  const MASTER = new Set([0x1a45dfa3, 0x18538067, 0x1654ae6b, 0xae, 0xe0]); // EBML/Segment/Tracks/TrackEntry/Video
  let width = 0;
  let height = 0;
  const walk = (start: number, end: number, depth: number, budget: { n: number }): void => {
    let pos = start;
    while (pos < end && budget.n > 0) {
      budget.n -= 1;
      const id = readVint(pos, true);
      if (!id) return;
      const size = readVint(pos + id.length, false);
      if (!size) return;
      const dataStart = pos + id.length + size.length;
      // 全ビット 1 は未知サイズ (Segment 等)。マスター要素だけ中へ進む。
      const unknown = size.value === Math.pow(2, 7 * size.length) - 1;
      const dataEnd = unknown ? end : Math.min(dataStart + size.value, end);
      if (MASTER.has(id.value) && depth < 8) {
        walk(dataStart, dataEnd, depth + 1, budget);
      } else if (!unknown && (id.value === 0xb0 || id.value === 0xba || id.value === 0x54b0 || id.value === 0x54ba)) {
        // PixelWidth / PixelHeight / DisplayWidth / DisplayHeight (uint)。
        let v = 0;
        for (let i = dataStart; i < dataEnd; i += 1) v = v * 256 + b[i];
        if (id.value === 0xb0 || id.value === 0x54b0) width = Math.max(width, v);
        else height = Math.max(height, v);
      }
      if (unknown || dataEnd <= pos) return;
      pos = dataEnd;
    }
  };
  walk(0, b.length, 0, { n: 100000 });
  return width > 0 && height > 0 ? { width, height } : null;
}

export async function readVideoDimensions(file: Blob, mimeType: string): Promise<VideoDimensions | null> {
  if (mimeType === "video/mp4" || mimeType === "video/quicktime" || mimeType === "video/3gpp") {
    return readMp4VideoDimensions(file);
  }
  if (mimeType === "video/x-msvideo") {
    // AVI: avih チャンク本文の dwWidth/dwHeight (本文 offset 32 / 36)。
    try {
      const b = await readSlice(file, 0, Math.min(file.size, 1024 * 1024));
      for (let i = 0; i + 48 <= b.length; i += 1) {
        if (asciiAt(b, i, 4) !== "avih") continue;
        const width = u32le(b, i + 8 + 32);
        const height = u32le(b, i + 8 + 36);
        if (width > 0 && height > 0) return { width, height };
      }
    } catch { /* 下で null */ }
    return null;
  }
  if (mimeType === "video/webm" || mimeType === "video/x-matroska") {
    // Tracks は通常先頭付近 (最初の Cluster より前) にある。
    try {
      return parseWebmVideoDimensions(await readSlice(file, 0, Math.min(file.size, 8 * 1024 * 1024)));
    } catch {
      return null;
    }
  }
  return null;
}


/** WebM/Matroska の TrackType 集合 (1=映像、2=音声) を EBML から読む。 */
function webmTrackTypes(bytes: Uint8Array): Set<number> {
  const b = bytes;
  const types = new Set<number>();
  const readVint = (pos: number, keepMarker: boolean): { value: number; length: number } | null => {
    if (pos >= b.length) return null;
    const first = b[pos];
    if (first === 0) return null;
    let length = 1;
    let mask = 0x80;
    while (length <= 8 && !(first & mask)) {
      length += 1;
      mask >>= 1;
    }
    if (length > 8 || pos + length > b.length) return null;
    let value = keepMarker ? first : first & (mask - 1);
    for (let i = 1; i < length; i += 1) value = value * 256 + b[pos + i];
    return { value, length };
  };
  const MASTER = new Set([0x1a45dfa3, 0x18538067, 0x1654ae6b, 0xae]);
  const walk = (start: number, end: number, depth: number, budget: { n: number }): void => {
    let pos = start;
    while (pos < end && budget.n > 0) {
      budget.n -= 1;
      const id = readVint(pos, true);
      if (!id) return;
      const size = readVint(pos + id.length, false);
      if (!size) return;
      const dataStart = pos + id.length + size.length;
      const unknown = size.value === Math.pow(2, 7 * size.length) - 1;
      const dataEnd = unknown ? end : Math.min(dataStart + size.value, end);
      if (MASTER.has(id.value) && depth < 8) {
        walk(dataStart, dataEnd, depth + 1, budget);
      } else if (!unknown && id.value === 0x83) {
        // TrackType (uint)
        let v = 0;
        for (let i = dataStart; i < dataEnd; i += 1) v = v * 256 + b[i];
        types.add(v);
      }
      if (unknown || dataEnd <= pos) return;
      pos = dataEnd;
    }
  };
  walk(0, b.length, 0, { n: 100000 });
  return types;
}

/** MP4 系コンテナに映像サンプルエントリ (avc1 等) があるか先頭・末尾で探す。 */
async function mp4HasVideoSampleEntry(file: Blob): Promise<boolean> {
  const names = [...VIDEO_SAMPLE_ENTRIES];
  const scan = (b: Uint8Array): boolean => {
    for (let i = 0; i + 4 <= b.length; i += 1) {
      if (names.includes(asciiAt(b, i, 4))) return true;
    }
    return false;
  };
  try {
    const head = await readSlice(file, 0, Math.min(file.size, 4 * 1024 * 1024));
    if (scan(head)) return true;
    if (file.size > 4 * 1024 * 1024) {
      const tail = await readSlice(file, file.size - 4 * 1024 * 1024, file.size);
      if (scan(tail)) return true;
    }
  } catch {
    return true; // 読めないものは映像として扱い、寸法検査で弾く (fail-closed)
  }
  return false;
}

/** MIME が空・汎用 (application/octet-stream) のとき、中身と拡張子から
 *  許可形式を推定する。推定できなければ null (後段のマジック検査も通る
 *  ものだけが最終的に許可される)。 */
async function sniffUploadMimeType(file: File | Blob, ext: string): Promise<string | null> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  } catch {
    return null;
  }
  const ascii = (off: number, len: number) => String.fromCharCode(...head.subarray(off, off + len));
  const byExt: Record<string, string> = {};
  for (const [mime, exts] of Object.entries(EXTENSIONS_BY_MIME)) {
    for (const e of exts) if (!(e in byExt)) byExt[e] = mime;
  }
  const candidate = byExt[ext];
  if (candidate && (await matchesMagicBytes(file, candidate))) {
    // 2026-12-15 ボイスメッセージ: MIME 空の音声 webm / 3gp は拡張子だけ
    // では動画 (video/webm / video/3gpp) と区別がつかず、動画寸法検査で
    // 「動画の寸法を確認できませんでした」と弾かれていた。映像トラックが
    // 無いものは音声として扱う (映像トラックがある壊れた動画は従来どおり
    // 動画として寸法検査で弾く)。
    if (candidate === "video/webm") {
      const dims = await readVideoDimensions(file, candidate);
      if (!dims) {
        try {
          const trackTypes = webmTrackTypes(await readSlice(file, 0, Math.min(file.size, 8 * 1024 * 1024)));
          if (!trackTypes.has(1)) return "audio/webm";
        } catch { /* 動画として扱う */ }
      }
    }
    if (candidate === "video/3gpp") {
      const dims = await readVideoDimensions(file, candidate);
      if (!dims && !(await mp4HasVideoSampleEntry(file))) return "audio/3gpp";
    }
    return candidate;
  }
  const img = sniffImageMime(head);
  if (img) return img;
  if (head.length >= 12 && ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (brand === "avif") return "image/avif"; // avis (アニメーション) は #14 で拒否
    if (["heic", "heix", "hevc", "heim", "heis"].includes(brand)) return "image/heic";
    if (["mif1", "mif2", "msf1"].includes(brand)) return "image/heif";
    if (brand.startsWith("3gp")) return "video/3gpp";
    if (brand === "qt  ") return "video/quicktime";
    if (brand.startsWith("M4A")) return "audio/mp4";
    return "video/mp4";
  }
  if (head.length >= 4 && [0x1a, 0x45, 0xdf, 0xa3].every((v, i) => head[i] === v)) {
    return ext === "mkv" ? "video/x-matroska" : "video/webm";
  }
  return null;
}

export async function validateUploadFile(file: File | Blob, originalName: string, rawMimeType: string, folder: string) {
  let ext = originalName.includes(".") ? originalName.split(".").pop()?.toLowerCase() || "" : "";
  const allowed = new Set([...IMAGE_TYPES, ...VIDEO_TYPES, ...AUDIO_TYPES, ...DOCUMENT_TYPES]);
  let mimeType = normalizeUploadMimeType(rawMimeType);
  // ブラウザが MIME を付けない/汎用で送る録画・写真は中身から判定する。
  if (!mimeType || mimeType === "application/octet-stream") {
    mimeType = (await sniffUploadMimeType(file, ext)) || "";
  }
  if (!mimeType || !allowed.has(mimeType)) {
    const shown = /^[a-z0-9][a-z0-9.+-]{0,40}\/[a-z0-9][a-z0-9.+-]{0,40}$/.test(mimeType)
      ? `（${mimeType}）`
      : ext && /^[a-z0-9]{1,8}$/.test(ext) ? `（.${ext}）` : "";
    return {
      ok: false as const,
      error: `この種類のファイルはアップロードできません${shown}。対応形式は画像（JPEG・PNG・GIF・WebP・HEIC・AVIF）・動画（MP4・WebM・MOV・MKV）・音声・PDF・ZIPです`,
    };
  }
  // 拡張子が無い録画 Blob 等は MIME から補う (危険拡張子は下で弾く)。
  if (!ext) ext = (EXTENSIONS_BY_MIME[mimeType] || [])[0] || "";
  if (!ext || DANGEROUS_EXTENSIONS.has(ext)) return { ok: false as const, error: "危険な拡張子のファイルはアップロードできません" };
  // 拡張子と MIME がずれている場合 (.mov を .mp4 名で選んだ等) は、
  // 下のマジック検査で中身が MIME と一致することを確認した上で、
  // 保存拡張子を正しいものに直して通す。危険拡張子は上で弾いている。
  // 投稿とDMは動画・音声・PDF・ZIPなどの添付を許可する。
  // プロフィール画像/チャンネル画像/カスタム絵文字/サーバーアイコンだけ画像に限定する。
  // 2026-12-16 連続スイープ 0941 #8: フォルダ別種別制限に新規
  // フォルダを登録する。wiki/live/games は画像のみ、logs/stories は
  // 画像・動画のみ (従来は API 直叩きで ZIP/PDF/動画 40MB を保存できた)。
  if (["avatars", "channels", "emojis", "servers", "wiki", "live", "games"].includes(folder) && !mimeType.startsWith("image/")) {
    return { ok: false as const, error: "この場所には画像のみアップロードできます" };
  }
  if (["logs", "stories"].includes(folder) && !mimeType.startsWith("image/") && !mimeType.startsWith("video/")) {
    return { ok: false as const, error: "この場所には画像・動画のみアップロードできます" };
  }
  // 2026-12-16 連続スイープ 0941 #15: text/plain はマジック検査が
  // 無いため、HTML らしい中身の .txt を弾く (ImageKit 側の
  // Content-Type/nosniff が確認できず、スニッフィングで HTML として
  // 開く可能性がある)。
  if (mimeType === "text/plain") {
    try {
      const headText = new TextDecoder().decode(
        new Uint8Array(await file.slice(0, 4096).arrayBuffer())
      );
      if (/^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<script[\s>]|<svg[\s>]|<iframe[\s>])/i.test(headText)) {
        return { ok: false as const, error: "HTML形式のテキストファイルはアップロードできません" };
      }
    } catch {
      return { ok: false as const, error: "ファイルの中身を確認できませんでした" };
    }
  }
  if (!(await matchesMagicBytes(file, mimeType))) {
    return { ok: false as const, error: `ファイルの中身と形式（${mimeType}）が一致しません。別のファイルで試してね` };
  }
  if (!(EXTENSIONS_BY_MIME[mimeType] || []).includes(ext)) {
    ext = (EXTENSIONS_BY_MIME[mimeType] || [])[0] || ext;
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
  // #16: 動画は解像度上限 (4K まで) もヘッダから確認する。
  if (VIDEO_TYPES.has(mimeType)) {
    const dims = await readVideoDimensions(file, mimeType);
    if (!dims) {
      return { ok: false as const, error: "動画の寸法を確認できませんでした" };
    }
    if (
      dims.width > MAX_VIDEO_DIMENSION ||
      dims.height > MAX_VIDEO_DIMENSION ||
      dims.width * dims.height > MAX_VIDEO_PIXELS
    ) {
      return { ok: false as const, error: "動画の解像度が大きすぎます(4Kまで)" };
    }
  }
  return { ok: true as const, ext, mimeType };
}
