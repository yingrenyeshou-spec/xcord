# Xcord AI機能 セットアップ手順

## 1. 環境変数
`.env` に以下を追加してください(`.env.example` にひな形あり)。

```
OPENROUTER_API_KEY=""      # https://openrouter.ai/keys (AIメンション/AIチャンネル/AI検索)
GEMINI_API_KEY=""          # https://aistudio.google.com/app/apikey (AI要約/AI翻訳)
AI_BOT_USERNAME="xcord"    # 省略可。AIアカウントのユーザー名(@xcord とメンションすると反応)
```
Pollinations AI(画像生成)はAPIキー不要です。

### 複数APIキー(レート制限フェイルオーバー)

無料枠はレート制限(429)に当たりやすいため、キーを複数用意しておくと自動で切り替わります。

```
OPENROUTER_API_KEYS="sk-or-xxxx1,sk-or-xxxx2,sk-or-xxxx3"
GEMINI_API_KEYS="AIzaxxxx1,AIzaxxxx2"
```

- `*_API_KEYS`(複数形・カンマ区切り)を設定すると、単一形の `*_API_KEY` より優先される。
- 呼び出しごとに前回成功したキーの次の番号から試すので、キー間で負荷が分散される。
- あるキーが429やエラーを返した場合、登録した他のキーへ自動でフェイルオーバーする。全キーが失敗した場合のみエラーになる。
- 1つしかキーがない場合は今まで通り `OPENROUTER_API_KEY` / `GEMINI_API_KEY` だけで動作する。

## 2. DBマイグレーション
Prismaスキーマに以下を追加しています。マイグレーションを実行してください。

```
npx prisma migrate dev --name ai_features
# 本番環境では
npx prisma migrate deploy
```

- `User.isBot`
- `Server.aiEnabled / aiAutoReplyAll / aiProvider / aiChannelId`
- `PostTranslation`(翻訳キャッシュ) / `PostAiSummary`(要約キャッシュ)

## 3. AIボットアカウントの作成
```
npm run db:seed
```
`prisma/seed.js` が `@xcord` (表示名: Xcord AI) を自動作成します。すでに存在する場合はスキップされます。

## 4. 実装済み機能
| 機能 | 呼び出し場所 | 使用AI |
|---|---|---|
| AIメンション | 投稿で `@xcord` とメンション → 親投稿チェーンを渡して自動返信 | OpenRouter(無料枠) |
| AIチャンネル | サーバー設定 → 「AI設定」タブで有効化・チャンネル選択・全発言自動応答 | OpenRouter / Gemini |
| AI要約 | 投稿本文下の「AI要約」ボタン | Gemini |
| 自動翻訳 | 投稿本文下の「翻訳」ボタン(翻訳表示⇄原文表示) | Gemini |
| Xcord AI Studio(画像生成) | サイドバー「Xcord AI Studio」→「画像生成」タブ → アイコン/バナー/背景テンプレート生成 | Pollinations AI |
| Xcord AI Studio(AIチャット) | サイドバー「Xcord AI Studio」→「AIチャット」タブ → モデルを選んで会話。gpt-oss-20b/gemma-3-27bはコード生成対応で、複数ファイルは個別ダウンロード/まとめてzipダウンロード可。画像生成モードで画像もチャット内生成可 | OpenRouter(gpt-oss-20b / gemma-3-27b) / Gemini |
| AI検索 | 探索ページの「AI検索」トグル | OpenRouter + 簡易RAG(投稿全文検索) |

## 5. 既知の制約・今後の改善候補
- チャンネルメッセージ(Discord風チャンネル)の自動翻訳には未対応(投稿のみ)。
- AI検索は埋め込みベクトルではなく `contains` によるキーワード全文検索です(簡易RAG)。精度を上げる場合はベクトルDB導入を検討してください。
- OpenRouter無料枠モデルはレート制限が発生しやすいため、`OPENROUTER_MODEL` で単一モデルを切り替えるか、`OPENROUTER_MODELS="modelA,modelB"` のように複数モデルを指定してモデル単位でもフェイルオーバーできます。
