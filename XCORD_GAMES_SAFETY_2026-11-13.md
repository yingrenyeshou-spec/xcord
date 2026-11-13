# Xcord ゲーム追加 + SNS 安全点検 (2026-11-13)

対象: 既存の Xcord (Next.js 15 / App Router / TypeScript / Tailwind / Prisma / Socket.IO) に
**作り直さずに追加**した内容と、安全性の点検・修正の記録。

---

## 1. スマブラ風 対戦アクション「スマッシュ対戦」の基盤

| 追加ファイル | 役割 |
| --- | --- |
| `src/lib/fighterEngine.ts` | 描画に依存しないゲームエンジン本体 (120Hz 固定ステップ) |
| `src/components/games/FighterGame.tsx` | Canvas 描画・入力・HUD・設定 UI |

実装した「基盤」:
- **固定タイムステップ** `stepMatch(state, dt, [p1, p2])` — 実時間を 1/120 秒に分割。タブ復帰時の
  巨大な dt はクランプし、1 フレーム最大 6 ステップまで。
- **物理**: 重力・最大落下速度・地上/空中の加速と摩擦・二段ジャンプ・急降下。
- **足場**: 上から乗る「すり抜け足場 (`oneWay`)** と、横からも当たる「壁付き足場」の 2 種類。
  ステージ 3 面 (夕暮れの波止場 / 空中庭園 / 溶鉱炉)、場外判定 (blast zone) 付き。
- **ダメージ % と吹っ飛び**: `kb = baseKb + ダメージ × growthKb`。% が高いほど遠くへ飛ぶ。
- **ストック制**: 場外で 1 ストック減少 → 復帰 (0.9 秒待ち + 1.6 秒無敵) → 0 で試合終了。
- **技**: 3 段の発生/判定/硬直 (`startup` / `active` / `recovery`)。弱攻撃・ダッシュ攻撃・
  空中攻撃・シールド (ダメージと吹っ飛びを軽減、削り切られるとガード不能)。
- **CPU**: easy / normal / hard の 3 段階 (反応速度・攻撃頻度・シールド率が変わる)。
- **オンライン対戦への拡張点**: エンジンは DOM 非依存で、入力は `[FighterInput, FighterInput]` を
  渡すだけ。サーバー権威で同じ `stepMatch` を回し、入力をソケットで中継すればそのまま
  ネット対戦へ移行できる (このアプリは Socket.IO を既に使用)。
- キャラクター・技名はすべてオリジナル。任天堂の素材・名称は使用していない。

検証: ヘッドレスで `stepMatch` を回し、KO とストック減少・決着まで到達することを確認。

---

## 2. クリッカーゲームの作り込み

`src/components/games/ClickerGame.tsx` (サーバー通信なし・localStorage のみ)

- 手動クリック + **施設 6 種**による自動生産 (毎秒レート)。
- **コストの指数的スケーリング** (`base × growth^所持数`)、**一括購入 ×1 / ×10 / 最大**
  (最大は二分探索で算出)。
- **オフライン収入**: 最終プレイ時刻との差から算出。**上限 8 時間**。
- **クリック強化 3 種** (Lv 制、コスト逓増) と、施設アンロック条件 (累計獲得額)。
- **バージョン付きセーブ** (`v: 1`) + 破損データの項目別検証 (`normalize`)、
  値の上限クランプ、1 秒間隔 + 画面離脱時の保存。
- 数値は K/M/B/T 表記。リセットは確認ダイアログ付き。
- スコアはサーバーへ送信しない (チート耐性の問題を作らない)。ゲーム内記録のみ
  `gameStats` に保存し、実績判定に使用。

検証: 型チェック + 本番ビルド通過。数値計算 (コスト/最大購入数) は純粋関数。

---

## 3. SNS としての安全点検と修正

| # | 重大度 | 内容 | 対応 |
| --- | --- | --- | --- |
| 1 | 高 | 投稿本文・プロフィールの URL をそのまま `<a href>` に入れていた (`LinkChip` / `OgpCard` / プロフィールの website)。`javascript:` 等を踏ませられる余地 | `src/lib/safeHref.ts` を新設し、**http(s) 以外・user:pass@host・2048 文字超を拒否**。該当 5 箇所を差し替え。外部リンクは `noopener noreferrer nofollow` に統一 |
| 2 | 中 | OGP の `og:image` は外部サイトが自由に指定できる値。そのまま画像 URL として使っていた | `safeHref` を通してから描画。壊れた/非 http(s) はカード自体を簡易チップにフォールバック |
| 3 | 中 | AI チャットが返した URL を `<a href={m.content}>` に直接渡していた | 同上 (`rel="noreferrer noopener"` 付き) |
| 4 | 中 | 添付ファイルのダウンロードリンクも生 URL | `AttachmentGrid` / `Lightbox` で `safeHref` を経由 |
| 5 | 低 | Webhook のトークン比較が `!==` (タイミング差が漏れる) | 既存の `secretsEqual` (SHA-256 + `timingSafeEqual`) に置換 |

点検して**問題なしと確認**した項目:
- **XSS**: `dangerouslySetInnerHTML` の使用 0 件。React の自動エスケープで本文は描画。
  `eval` / `new Function` / `innerHTML =` / `document.write` も 0 件。
- **認可 (IDOR)**: 全 API ルートを走査。`/api/admin/*` と `/api/support/[id]/resolve` は
  `requireAdminSession()` (JWT ではなく **DB の isAdmin を再確認**) で保護。
  `/api/bot/*` は Bot トークン、`/api/webhooks/*` はトークン、`/api/internal/*` は
  `x-internal-secret`。それ以外は `getServerSession` で本人確認済み。
- **ミドルウェア**: 未ログインは全ページで `/login` へ、`/api/*` は 401。
  公開は `/login` `/register` `/recover` `/support` と認証系 API のみ。
- **シークレット**: ハードコードされた API キー・秘密鍵なし (全て `process.env`)。
- **アップロード**: MIME と拡張子の一致を強制、`js/html/svg/exe/sh` 等の危険拡張子を拒否、
  プロフィール画像系フォルダは画像のみ、同時アップロード数に上限。
- **SSRF**: `/api/ogp` はプライベート IP / link-local / localhost を解決段階で拒否し、
  リダイレクトもホップごとに検証。本文 1MB・6 秒でタイムアウト。
  `safeRemoteImage` は CIDR 判定付き。
- **レート制限**: 登録・投稿・OGP・ゲーム提出などに設定済み (プロセス内メモリ方式。
  単一インスタンス前提なので、水平スケール時は Redis 実装に切り替えること)。
- **セキュリティヘッダ**: `frame-ancestors 'self'` / `nosniff` / `Referrer-Policy` /
  `Permissions-Policy` / HSTS を `next.config.js` で付与済み。

### 残っている推奨事項 (未対応・運用判断)
1. CSP の `script-src` が未設定。nonce ベースの本格 CSP は Next.js のインライン
   スクリプト都合でビルド設定の変更が必要なため、今回は触っていない。
2. レート制限がプロセス内メモリ。複数インスタンス化するなら Redis へ。
3. `isRateLimited` のキーに IP を使う箇所は、プロキシ配下で `x-forwarded-for` を
   偽装されうる。信頼できるプロキシ段数に応じた取り出しに直すのが望ましい。

---

## 4. ゲームハブへの統合

- `src/components/games/GamesHub.tsx` に 2 タイトルを追加 (`next/dynamic` で遅延読み込み)。
- `src/lib/gameStats.ts` の `GameKey` に `fighter` / `clicker` を追加し、実績 5 種を追加。
- デイリーチャレンジは「勝敗を記録できるゲーム」だけから抽選するよう変更
  (`DAILY_GAMES`)。クリッカーは勝ち負けが無いため対象外。

---

## 5. 検証結果

```
npx tsc --noEmit   → 追加ファイルにエラーなし
npx next build     → ✓ Compiled successfully ( /games も生成 )
node server.js     → /login 200 / 未認証の /games は 307 でリダイレクト
ヘッドレス実行      → KO 3 回で決着、ストック 0、勝者確定
```

`npx tsc` の既存エラー (Prisma 生成前の `PrismaClient` 型など) は
`npx prisma generate` 後に解消。DB を起動していないため `/api/health` は 503
(想定どおり。DB 接続はこの環境では用意していない)。
