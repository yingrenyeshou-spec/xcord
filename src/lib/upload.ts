"use client";
// 画像は「軽く」リサイズ・圧縮した後、サーバー経由でImageKitにアップロードし、
// 返ってきたURL(文字列)だけをDBに保存する。
// 以前のように base64 をDBに直接保存する方式はやめた
// (画質を落とさないと入らない上に、DB容量をすぐ圧迫していたため)。

// 画面表示に使わない超高解像度の元画像(スマホの元写真など)だけを
// ある程度の大きさに抑える。見た目ではほぼ気づかないレベルの設定。
// 2026-12-15 連続スイープ 0341 #15: PNG のチャンクを走査して
// APNG (acTL) と透明度 (IHDR カラータイプ 4/6・tRNS) を判定する。
// 従来は GIF/WebP 以外すべて白背景 JPEG 化しており、透明 PNG の
// 透明度と APNG のアニメーションが無言で消えていた。
export type PngInfo = { isPng: boolean; isApng: boolean; hasAlpha: boolean };
export function parsePngInfo(bytes: Uint8Array): PngInfo {
  const info: PngInfo = { isPng: false, isApng: false, hasAlpha: false };
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || !sig.every((v, i) => bytes[i] === v)) return info;
  info.isPng = true;
  let off = 8;
  while (off + 8 <= bytes.length) {
    const len =
      ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    if (type === "IHDR" && len >= 10 && off + 8 + 9 < bytes.length) {
      const colorType = bytes[off + 8 + 9];
      if (colorType === 4 || colorType === 6) info.hasAlpha = true;
    } else if (type === "tRNS") {
      info.hasAlpha = true;
    } else if (type === "acTL") {
      info.isApng = true;
    } else if (type === "IDAT" || type === "IEND") {
      break; // acTL は最初の IDAT より前にしか現れない
    }
    if (len > bytes.length) break;
    off += 8 + len + 4; // 長さ + 種別 + データ + CRC
  }
  return info;
}

function resizeToBlob(file: File, maxSize = 2048, quality = 0.92, forceExact = false, keepAlpha = false): Promise<Blob> {
  return new Promise((resolve, reject) => {
    // 2026-11-25 0341 #5: HEIC/TIFF は new Image() でデコードできず
    // 汎用エラーになるだけなので、MIME・拡張子で事前に判定して理由を明示する。
    if (
      file.type === "image/heic" || file.type === "image/heif" || file.type === "image/tiff" ||
      /\.(heic|heif|tif|tiff)$/i.test(file.name || "")
    ) {
      reject(new Error("HEIC/TIFF形式の画像には対応していません。JPEGまたはPNGに変換してから添付してください"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        // forceExact: 絵文字などは元画像が小さくても常に一定サイズへ揃える
        // (通常の投稿画像等は縮小のみ行い、小さい画像を無理に拡大してぼやけさせない)
        if (forceExact || width > maxSize || height > maxSize) {
          if (width >= height) { height = Math.round((height * maxSize) / width); width = maxSize; }
          else { width = Math.round((width * maxSize) / height); height = maxSize; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("canvas unsupported"));
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        // 2026-11-25 0341 #5: JPEG には透明度が無いため、透明 PNG を
        // そのまま描くと透明部分が黒になる。白で塗ってから描く。
        // 2026-12-15 0341 #15: 透明度を持つ PNG は白塗りせず PNG のまま
        // 出力して透明度を保持する (リサイズだけ行う)。
        if (!keepAlpha) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("画像の変換に失敗しました"))),
          keepAlpha ? "image/png" : "image/jpeg",
          quality
        );
      };
      img.onerror = reject;
      img.src = reader.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// GIF・アニメWebPはcanvasに描画すると1フレーム目だけの静止画になってしまい、
// アニメーションが失われる。Nitroの「アニメアイコン/アニメ絵文字/アニメバナー」を
// 無料開放するにあたり、これらの形式は圧縮をスキップして元ファイルのまま
// アップロードすることでアニメーションを保持する(サイズ上限は/api/upload側で担保)。
function isAnimatableType(type: string): boolean {
  return type === "image/gif" || type === "image/webp";
}

import {
  checkVideoFile,
  toAttachmentMeta,
  POST_VIDEO_MAX_SECONDS,
  POST_VIDEO_MAX_BYTES,
  type AttachmentMeta,
} from "./videoLimits";

// 2026-11-27 日次スイープ #23: 描画アップロードにタイムアウトが無かった。
// GamePanel の他の通信はすべて fetchWithTimeout (15〜30秒) を使っているが、
// uploadBlob だけ素の fetch で、サーバーが応答しないと uploadDrawingPng が
// 永遠に await され、提出ボタンが「アップロード中…」のまま固まっていた。
// 30秒で Abort し、タイムアウト／通信エラーなら1回だけ再試行する。
// HTTP エラー (4xx/5xx) はサーバーの判断なので再試行しない。
export const UPLOAD_TIMEOUT_MS = 30000;
// 2026-12-12 連続スイープ 1941 #16: 動画 (最大40MB) 用の長めの上限。
// 通常の30秒では遅い回線で正当なアップロードまで切れてしまうため5分にする。
export const VIDEO_UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const UPLOAD_MAX_ATTEMPTS = 2; // 初回 + 再試行1回

// タイムアウトであることが呼び出し側から分かるようにする (code / retryable)。
// GamePanel の submitDrawing は catch で e.message を表示し、finally で
// uploadingDrawing を戻すため、この例外が投げられればボタンは復帰する。
export class UploadTimeoutError extends Error {
  code = "upload-timeout";
  retryable = true;
  constructor(ms: number = UPLOAD_TIMEOUT_MS) {
    super(`アップロードがタイムアウトしました（${Math.round(ms / 1000)}秒）。もう一度お試しください`);
    this.name = "UploadTimeoutError";
  }
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, ms = UPLOAD_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// 2026-12-17 ユーザー報告「mp3とかdmとかで送れない」: 音声・ファイルは
// uploadRawFile 経由で一律30秒タイムアウトだった。数MBのmp3や
// FLAC/WAVはRender無料プラン+ImageKit転送で30秒を超え、再試行も
// 同じ30秒で切れて送れなかった。2MB超は動画と同じ5分にし、
// XHRで進捗 (%) をトースト表示する。
export const LARGE_FILE_UPLOAD_TIMEOUT_MS = VIDEO_UPLOAD_TIMEOUT_MS;
const AUDIO_EXT_RE = /\.(mp3|m4a|ogg|oga|opus|wav|aac|flac|aiff|aif|webm|3gp)$/i;
export function isAudioFile(file: { type?: string; name?: string }): boolean {
  return (file.type || "").startsWith("audio/") || AUDIO_EXT_RE.test(file.name || "");
}

function uploadBlobWithProgress(blob: Blob, folder: string, fileName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", blob, fileName);
    form.append("folder", folder);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.timeout = LARGE_FILE_UPLOAD_TIMEOUT_MS;
    let lastShown = 0;
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || blob.size <= 2 * 1024 * 1024) return;
      const pct = Math.floor((e.loaded / e.total) * 100);
      const milestone = pct >= 100 ? 100 : Math.floor(pct / 25) * 25;
      if (milestone > lastShown && milestone < 100) {
        lastShown = milestone;
        window.dispatchEvent(new CustomEvent("app:toast", {
          detail: { text: `${fileName} アップロード中 ${milestone}%`, kind: "discord" },
        }));
      }
    };
    xhr.onload = () => {
      let data: { url?: string; error?: string } = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* 下で汎用エラー */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.url) resolve(data.url);
      else reject(new Error(data.error || "アップロードに失敗しました"));
    };
    xhr.ontimeout = () => reject(new UploadTimeoutError(LARGE_FILE_UPLOAD_TIMEOUT_MS));
    xhr.onerror = () => reject(new Error("アップロード中に通信が切れました。もう一度お試しください"));
    xhr.send(form);
  });
}

async function uploadBlob(blob: Blob, folder: string, fileName: string): Promise<string> {
  if (blob.size > 2 * 1024 * 1024) return uploadBlobWithProgress(blob, folder, fileName);
  let lastError: unknown = null;
  for (let attempt = 0; attempt < UPLOAD_MAX_ATTEMPTS; attempt++) {
    const form = new FormData();
    form.append("file", blob, fileName);
    form.append("folder", folder);
    try {
      const res = await fetchWithTimeout("/api/upload", { method: "POST", body: form }, UPLOAD_TIMEOUT_MS);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "アップロードに失敗しました");
      }
      const data = await res.json();
      return data.url as string;
    } catch (e) {
      // タイムアウト (AbortError) と通信エラー (TypeError) だけ再試行する。
      const isTimeout = e instanceof DOMException && e.name === "AbortError";
      const isNetworkError = e instanceof TypeError;
      if ((isTimeout || isNetworkError) && attempt + 1 < UPLOAD_MAX_ATTEMPTS) {
        lastError = e;
        continue;
      }
      if (isTimeout) throw new UploadTimeoutError();
      if (isNetworkError) {
        const err = new Error("アップロード中に通信が切れました。もう一度お試しください");
        (err as unknown as { code: string }).code = "upload-network-error";
        (err as unknown as { retryable: boolean }).retryable = true;
        throw err;
      }
      throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("アップロードに失敗しました");
}

// 伝言ゲーム: 描いた絵 (canvas の PNG) を /api/upload の "games" フォルダへ送る。
// 完成品だけを HTTP で送る (描画中のストロークはソケットで送らない)。
export async function uploadDrawingPng(blob: Blob): Promise<string> {
  return uploadBlob(blob, "games", `drawing-${Date.now()}.png`);
}

// 呼び出し側(ImageUploadButton, 設定画面など)は変更なしで使えるよう、
// 関数名・引数の形は既存のまま維持している。戻り値は base64 ではなく
// ImageKit上の画像URLになった。
export async function compressImage(
  file: File,
  maxSize = 2048,
  quality = 0.92,
  folder: "posts" | "avatars" | "dm" | "channels" | "emojis" | "stories" | "servers" = "posts"
): Promise<string> {
  // 2026-11-29 連続スイープ 1541 #14: FileReader でメモリに読む前に
  // サイズ・種別をチェックする（20MB超・非画像を理由付きで拒否）。
  // 従来は数百MBのファイルも data URL として丸ごと読んでから失敗した。
  if (file.size > 20 * 1024 * 1024) {
    throw new Error("画像は20MB以下のものを選択してください");
  }
  if (file.type && !file.type.startsWith("image/")) {
    throw new Error("画像ファイルを選択してください");
  }
  // 2026-12-15 0341 #15: SVG はサーバー側 (uploadValidation) が
  // スクリプト混入防止のため受け付けない。従来は canvas で白背景
  // JPEG に無言変換されていたため、理由を出して断る。
  if (file.type === "image/svg+xml" || /\.svg$/i.test(file.name || "")) {
    throw new Error("SVG形式の画像には対応していません。PNGまたはJPEGに変換してから添付してください");
  }
  if (isAnimatableType(file.type)) {
    return uploadBlob(file, folder, file.name || "image.gif");
  }
  // 2026-12-15 0341 #15: PNG は中身を見て APNG / 透明度を判定する。
  // APNG は canvas を通すと静止画になるため元ファイルのまま上げる
  // (MIME はサーバーが受ける image/png に揃える)。透明 PNG は
  // PNG 出力で透明度を保持する。それ以外は従来通り JPEG 化する。
  if (file.type === "image/png" || file.type === "image/apng" || /\.(png|apng)$/i.test(file.name || "")) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = parsePngInfo(bytes);
    if (info.isApng || file.type === "image/apng" || /\.apng$/i.test(file.name || "")) {
      const raw = new Blob([bytes], { type: "image/png" });
      return uploadBlob(raw, folder, "image.png");
    }
    if (info.hasAlpha) {
      const blob = await resizeToBlob(file, maxSize, quality, folder === "emojis", true);
      return uploadBlob(blob, folder, "image.png");
    }
  }
  const blob = await resizeToBlob(file, maxSize, quality, folder === "emojis");
  return uploadBlob(blob, folder, "image.jpg");
}

export async function compressImages(
  files: FileList | File[],
  maxSize = 2048,
  quality = 0.92,
  folder: "posts" | "avatars" | "dm" | "channels" | "emojis" | "stories" | "servers" = "posts"
): Promise<string[]> {
  const arr = Array.from(files).slice(0, 4); // 一度に最大4枚
  const results: string[] = [];
  for (const f of arr) {
    if (!f.type.startsWith("image/")) continue;
    try {
      results.push(await compressImage(f, maxSize, quality, folder));
    } catch {
      /* skip */
    }
  }
  return results;
}

// 画像以外(動画・HTMLファイルなど)はcanvasで圧縮できないため、そのままアップロードする。
// サーバー側(/api/upload)で許可されている種類・サイズかは改めてチェックされる。
async function uploadRawFile(file: File, folder: string): Promise<string> {
  return uploadBlob(file, folder, file.name || "file");
}

// P2-2: 動画用。/api/upload が動画の場合に返す posterUrl (ImageKit 変換 URL)
// も一緒に受け取る。ポスターが無い場合 (非 ImageKit 等) は posterUrl=null。
async function uploadRawFileWithPoster(
  file: File,
  folder: string
): Promise<{ url: string; posterUrl: string | null }> {
  const form = new FormData();
  form.append("file", file, file.name || "file");
  form.append("folder", folder);
  // 2026-12-12 連続スイープ 1941 #16: 動画経路だけ素の fetch でタイムアウトが
  // 無く、応答が止まると進行中ロックが解除されず添付が永久に固まっていた。
  // 動画サイズに合わせて長めの上限で fetchWithTimeout を使う (再試行はしない:
  // 大容量の再送はコストが高いため、エラー表示で選び直してもらう)。
  let res: Response;
  try {
    res = await fetchWithTimeout("/api/upload", { method: "POST", body: form }, VIDEO_UPLOAD_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new UploadTimeoutError(VIDEO_UPLOAD_TIMEOUT_MS);
    }
    throw e;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "アップロードに失敗しました");
  }
  const data = await res.json();
  return { url: data.url as string, posterUrl: (data.posterUrl as string | null) ?? null };
}

// メッセージ添付用: 画像は圧縮してから、動画・HTML等はそのままアップロードする。
// 呼び出し側(ImageUploadButton)は種類を意識せず同じ関数を使える。
//
// 以前はここで失敗を握りつぶしていた(catch {} で無視)ため、本当は
// 「ファイル形式と拡張子が一致しません」等の具体的な理由があっても、
// 呼び出し側には常に「アップロードできませんでした」という汎用メッセージしか
// 伝わらず、原因の切り分けができなかった。エラーは呼び出し側に返すようにする。
//
// P1-2: 動画は送信前に loadedmetadata で長さ・解像度を事前チェックする
// (長さ超過はエラー、.mov/HEVC は警告として受け入れる)。チェック結果の
// メタデータ (durationSec/width/height/mime/sizeBytes) は meta として返し、
// 呼び出し側が投稿作成時にサーバーへ送る (Post.attachmentMeta に保存)。
// 既定の上限は投稿用 140 秒 / 40MB (サーバー側と同一)。ストーリー等は
// opts で上書きする (ストーリー動画は 60 秒 / 40MB)。
// 2026-11-24 1941 #14: 同じファイルを2回選ぶ／貼る重複添付の防止用。
// サーバーは毎回別URLを発行するためURL比較では検出できない。アップロード前に
// ファイルの署名 (name+size+lastModified) で突き合わせる。nameだけ・sizeだけ
// では別ファイルが誤って弾かれるため3要素の組み合わせにする。
export function fileSignature(file: File): string {
  return `${file.name}\0${file.size}\0${file.lastModified}`;
}

export async function uploadAttachments(
  files: FileList | File[],
  folder: "posts" | "avatars" | "dm" | "channels" | "emojis" | "stories" | "servers" = "posts",
  max = 4,
  opts: { maxSeconds?: number; maxBytes?: number } = {}
): Promise<{ urls: string[]; errors: string[]; meta: AttachmentMeta[]; warnings: string[]; succeededFiles: File[]; dropped: number }> {
  // 2026-11-29 連続スイープ 1941 #10: 上限を超えて切り捨てた件数を dropped
  // として返す (従来は無言で slice していた)。呼び出し側が「画像は4枚まで
  // です。N件は追加しませんでした」と知らせるために使う。
  const limit = Math.max(0, max);
  const allFiles = Array.from(files);
  const arr = allFiles.slice(0, limit);
  const dropped = Math.max(0, allFiles.length - arr.length);
  const urls: string[] = [];
  const errors: string[] = [];
  const meta: AttachmentMeta[] = [];
  const warnings: string[] = [];
  // 2026-11-24 1941 #14: アップロードに成功したファイル (urls/meta と同順)。
  // 呼び出し側が署名→URLの対応を登録するために返す。
  const succeededFiles: File[] = [];
  // P1-2: キー名は checkVideoFile と統一 (maxSeconds / maxBytes)。従来は
  // uploadAttachments だけ maxVideoSeconds/maxVideoBytes で、StoryComposerModal
  // からの上書きが型エラー (tsc) かつ実行時に無視されていた。
  const maxVideoSeconds = opts.maxSeconds ?? POST_VIDEO_MAX_SECONDS;
  const maxVideoBytes = opts.maxBytes ?? POST_VIDEO_MAX_BYTES;
  for (const f of arr) {
    try {
      // 2026-11-25 0341 #5: MIME が空などで image/ 判定を素通りした
      // HEIC/TIFF もここで弾き、理由を明示する (サーバーの汎用 400 にしない)。
      if (/\.(heic|heif|tif|tiff)$/i.test(f.name || "")) {
        errors.push("HEIC/TIFF形式の画像には対応していません。JPEGまたはPNGに変換してから添付してください");
        continue;
      }
      if (f.type.startsWith("image/")) {
        const url = await compressImage(f, 2048, 0.92, folder);
        urls.push(url);
        succeededFiles.push(f);
        meta.push({ url, kind: "image", mime: f.type || null, sizeBytes: f.size ?? null, durationSec: null, width: null, height: null, posterUrl: null });
      } else if (f.type.startsWith("video/")) {
        // P1-2: アップロード前に長さ・サイズをチェックする (超過はここで弾く)。
        const check = await checkVideoFile(f, { maxSeconds: maxVideoSeconds, maxBytes: maxVideoBytes });
        if (!check.ok) {
          errors.push(check.error || "動画を確認できませんでした");
          continue;
        }
        if (check.warning) warnings.push(check.warning);
        // P2-2: アップロード時にポスター URL も受け取り、メタに保存する。
        const uploaded = await uploadRawFileWithPoster(f, folder);
        urls.push(uploaded.url);
        succeededFiles.push(f);
        meta.push(toAttachmentMeta(uploaded.url, f, "video", check.probe, uploaded.posterUrl));
      } else {
        if (f.size > 40 * 1024 * 1024) {
          errors.push(`${f.name || "ファイル"} は大きすぎます(40MBまで)`);
          continue;
        }
        const url = await uploadRawFile(f, folder);
        urls.push(url);
        succeededFiles.push(f);
        meta.push({ url, kind: "file", mime: f.type || null, sizeBytes: f.size ?? null, durationSec: null, width: null, height: null, posterUrl: null });
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : "アップロードに失敗しました");
    }
  }
  return { urls, errors, meta, warnings, succeededFiles, dropped };
}
