// サーバー専用のImageKitクライアント。
// このファイルは絶対にクライアントコンポーネント("use client")からimportしないこと。
// IMAGEKIT_PRIVATE_KEY はブラウザに漏れてはいけない秘密鍵のため、
// Next.jsのAPI Route(サーバー側)からのみ使用する。
import ImageKit from "imagekit";

// ここで即座に `new ImageKit(...)` すると、環境変数が無いときに
// ImageKit SDK 自体が例外を投げ、Next.js のビルド(ページデータ収集)時に
// このファイルが import された瞬間にビルド全体が失敗してしまう。
// そのため実際に使う瞬間まで初期化を遅らせる(遅延初期化)。
let _imagekit: ImageKit | null = null;

export function getImageKit(): ImageKit {
  if (_imagekit) return _imagekit;

  const publicKey = process.env.IMAGEKIT_PUBLIC_KEY;
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY;
  const urlEndpoint = process.env.IMAGEKIT_URL_ENDPOINT;

  if (!publicKey || !privateKey || !urlEndpoint) {
    throw new Error(
      "IMAGEKIT_PUBLIC_KEY / IMAGEKIT_PRIVATE_KEY / IMAGEKIT_URL_ENDPOINT が未設定です。Renderダッシュボードの Environment で設定してください。"
    );
  }

  _imagekit = new ImageKit({ publicKey, privateKey, urlEndpoint });
  return _imagekit;
}
