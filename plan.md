# Xcord ソーシャル修正版の反映計画

## 目的
添付の `xcord-social-fixes.zip` に含まれる Xcord ソースをプロジェクトへ反映し、Stories、投稿、添付ファイル、返信・引用投稿の不具合修正を既存機能・データ構造と互換性を保って有効化する。

## 実装方針
- ZIP の `xcord-main/` をプロジェクトルートへ移行し、既存の Next.js カスタムサーバー、Socket.IO、Prisma 構成を維持する。
- Stories では入力バリデーション、非公開アカウントの可視性、リアクションの可視性、削除ブロードキャスト、クライアントの重複イベント、プレビュー URL と再生状態を確認する。
- 投稿では重複送信防止、失敗時の下書き保持、添付ファイル種別・プレビュー、同時アップロード制御、返信・引用対象の可視性検証、引用のみの下書きを確認する。
- Prisma の既存スキーマとマイグレーションを変更せず、依存関係を lockfile から復元する。
- `manus-routes.json` を Next.js のページ構成に同期し、TypeScript/JavaScript/JSON/CSS のホスト診断を有効化する。

## プロジェクト構造
- `src/app/`: Next.js App Router の画面と API Route。
- `src/components/`: 投稿、Stories、添付、リアルタイム UI コンポーネント。
- `src/lib/`: Prisma、認証、可視性、添付処理、外部連携の共通処理。
- `prisma/`: データモデルとマイグレーション。
- `server.js`: Next.js と Socket.IO を同一ポートで起動するカスタムサーバー。
- `public/manus-routes.json`: プレビュー/公開ルートの宣言。

## 互換性と制約
- 既存の API、Prisma モデル、環境変数名、Render 用起動方式を維持する。
- 秘密情報はソースへ書き込まず、プロジェクト環境変数を使用する。
- DB は共有されるため、検証で破壊的な書き込みや削除を行わない。

## 検証
依存関係を `npm ci` で復元し、Prisma Client 生成、構文・型チェック、`next build`、起動後の HTTP と `/manus-routes.json` を確認する。