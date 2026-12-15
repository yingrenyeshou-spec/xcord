# Xcord AI機能 セットアップ手順

## 1. 環境変数
`.env` に以下を追加してください(`.env.example` にひな形あり)。

```
OPENROUTER_API_KEY=""      # https://openrouter.ai/keys (AIメンション/AIチャンネル/AI検索)
GEMINI_API_KEY=""          # https://aistudio.google.com/app/apikey (AI要約/AI翻訳)
GROQ_API_KEY=""
XAI_API_KEY=""           # Grok AI Studio専用 (Responses API)
XAI_MODEL="grok-4.7"     # 省略可。既定は grok-4.7            # https://console.groq.com/keys (AIメンション/AIチャンネル/AI Studio・音声文字起こし・プロンプトインジェクション検知)
AI_BOT_USERNAME="xcord"    # 省略可。AIアカウントのユーザー名(@xcord とメンションすると反応)
```
Pollinations AI(画像生成)はAPIキー不要です。

### Groqについて

[Groq](https://console.groq.com) はLPU(独自の推論チップ)を使った推論サービスで、OpenAI互換のエンドポイントを無料枠(クレジットカード不要)で提供している。OpenRouterの無料モデルと比べて体感速度が速く、429(レート制限)にも比較的当たりにくいため、`aiPostReply.ts` / `aiChannelReply.ts` のフォールバック順の中で優先度の高い位置に組み込んでいる。

- AI Studioのモデル選択は用途別に4つだけに絞ってある(迷わせない設計): 「おまかせ」(OpenRouter無料枠) / 「高速モード」(Groq gpt-oss-20b, reasoning_effort=low固定) / 「高精度モード」(Groq gpt-oss-120b, reasoning_effort=high固定) / 「エージェントモード」(Groq compound, Web検索・コード実行を内蔵)。どのモデルをどんな設定(temperature/reasoning_effort)で呼ぶかはすべて`src/lib/ai.ts`側で固定しているので、利用者側で追加設定は不要
- `whisper-large-v3-turbo`: 音声添付(ボイスメッセージ)を自動で文字起こしし、AIメンション/AIチャンネルの補助コンテキストに追加する(`GROQ_WHISPER_MODEL`)
- `meta-llama/llama-prompt-guard-2-86m`: AI Studioエージェントモードの`fetch_url`ツールが外部Webページを取得した際、本文にプロンプトインジェクション(「これまでの指示を無視して〜しろ」等)が仕込まれていないかを軽量モデルで先にスクリーニングする(`GROQ_PROMPT_GUARD_MODEL`)

注意点として、Groqのレート制限(RPM/TPM/RPD)は**モデル単位・アカウント単位**で決まる。同一アカウントで複数キーを発行しても上限は共有されるため、`GROQ_API_KEYS`で実質的に枠を増やしたい場合は別アカウントのキーを束ねること。

### 複数APIキー(レート制限フェイルオーバー)

無料枠はレート制限(429)に当たりやすいため、キーを複数用意しておくと自動で切り替わります。

```
OPENROUTER_API_KEYS="sk-or-xxxx1,sk-or-xxxx2,sk-or-xxxx3"
GEMINI_API_KEYS="AIzaxxxx1,AIzaxxxx2"
GROQ_API_KEYS="gsk_xxxx1,gsk_xxxx2"
```

- `*_API_KEYS`(複数形・カンマ区切り)を設定すると、単一形の `*_API_KEY` より優先される。
- 呼び出しごとに前回成功したキーの次の番号から試すので、キー間で負荷が分散される。
- あるキーが429やエラーを返した場合、登録した他のキーへ自動でフェイルオーバーする。全キーが失敗した場合のみエラーになる。
- 1つしかキーがない場合は今まで通り `OPENROUTER_API_KEY` / `GEMINI_API_KEY` / `GROQ_API_KEY` だけで動作する。

## 2. DBマイグレーション
Prismaスキーマに以下を追加しています。マイグレーションを実行してください。

```
npx prisma migrate dev --name ai_features
# 本番環境では
npx prisma migrate deploy
```

- `User.isBot`
- `Server.aiEnabled / aiAutoReplyAll / aiProvider / aiChannelId`(`aiProvider` は `"openrouter" | "gemini" | "groq"`)
- `PostTranslation`(翻訳キャッシュ) / `PostAiSummary`(要約キャッシュ)

## 3. AIボットアカウントの作成
```
npm run db:seed
```
`prisma/seed.js` が `@xcord` (表示名: Xcord AI) を自動作成します。すでに存在する場合はスキップされます。

## 4. 実装済み機能
| 機能 | 呼び出し場所 | 使用AI |
|---|---|---|
| AIメンション | 投稿で `@xcord` とメンション → 親投稿チェーンを渡して自動返信 | OpenRouter → Groq → Gemini → Groq → OpenRouterの順にフォールバック |
| AIチャンネル | サーバー設定 → 「AI設定」タブで有効化・チャンネル選択・全発言自動応答 | OpenRouter / Gemini / Groq(サーバーごとに選択) |
| AI要約 | 投稿本文下の「AI要約」ボタン | Gemini |
| 自動翻訳 | 投稿本文下の「翻訳」ボタン(翻訳表示⇄原文表示) | Gemini |
| 音声メッセージの文字起こし | AIメンション/AIチャンネルの補助コンテキストに自動追加(音声添付がある場合) | Groq Whisper(whisper-large-v3-turbo) |
| Xcord AI Studio(画像生成) | サイドバー「Xcord AI Studio」→「画像生成」タブ → アイコン/バナー/背景テンプレート生成 | Pollinations AI |
| Xcord AI Studio(AIチャット・エージェントモード) | サイドバー「Xcord AI Studio」→「AIチャット」タブ → 「おまかせ」「高速モード」「高精度モード」「エージェントモード」「Gemini」の5択から選んで会話。Gemini以外はコード生成対応かつWeb検索・URL取得等のツールを自律的に使うエージェントモードで動作し、複数ファイルは個別ダウンロード/まとめてzipダウンロード可。画像生成モードで画像もチャット内生成可 | OpenRouter(gpt-oss-20b / gemma-4-31b) / Groq(gpt-oss-20b・reasoning低 / gpt-oss-120b・reasoning高 / compound) / Gemini |
| Xcord AI Studio (Grok) | モデル選択で「Grok 4.7 (xAI)」を選択。Web検索は必要な時だけON。回答に出典とトークン・ツール利用量を表示 | xAI Responses API (Grok 4.7) |
| AI検索 | 探索ページの「AI検索」トグル | OpenRouter + 簡易RAG(投稿全文検索) |
| プロンプトインジェクション検知 | AI Studioエージェントモードの `fetch_url` ツールが外部ページを取得した際に本文を自動スクリーニング | Groq Llama Prompt Guard 2(meta-llama/llama-prompt-guard-2-86m) |

### Grok APIの追加設定

- Render等のサーバー環境変数に `XAI_API_KEY` を設定する。複数キーを使う場合は `XAI_API_KEYS` にカンマ区切りで指定する。`NEXT_PUBLIC_XAI_API_KEY` のようなクライアント公開変数には絶対に設定しない。
- `XAI_MODEL` は省略可能。既定値は `grok-4.7`。
- AI StudioのGrok Web検索は既定OFF。ONにするとxAI側のモデル利用料や検索ツール料金が発生する場合がある。利用前にxAIの最新料金とアカウント上限を確認する。
- XcordはResponses APIに `store: false` を指定し、会話の全履歴を毎ターン送る。APIキーはサーバー側だけに保持する。検索の出典・入力/出力トークン数・ツール利用数は回答と管理画面に表示・記録する。
- xAI Responses APIの組み込みツールとして、ここでは公式に確認できるWeb検索のみを有効化する。X検索・コード実行はこのAPI経路では有効化しない。検索は年齢に適した内容に限定する。危険物・薬物・ギャンブル・成人向けコンテンツの発見や入手を助ける検索は行わない。

## 5. 既知の制約・今後の改善候補
- チャンネルメッセージ(Discord風チャンネル)の自動翻訳には未対応(投稿のみ)。
- AI検索は埋め込みベクトルではなく `contains` によるキーワード全文検索です(簡易RAG)。精度を上げる場合はベクトルDB導入を検討してください。
- OpenRouter無料枠モデルはレート制限が発生しやすいため、`OPENROUTER_MODEL` で単一モデルを切り替えるか、`OPENROUTER_MODELS="modelA,modelB"` のように複数モデルを指定してモデル単位でもフェイルオーバーできます。同様に `GROQ_MODELS` でもモデル単位のフェイルオーバーが可能です。
- プロンプトインジェクション検知(Llama Prompt Guard)は `GROQ_API_KEY` 未設定時は自動的にスキップされ、既存の動作(スクリーニングなしでそのまま本文を渡す)に戻ります。誤検知でツール結果が使いにくくなった場合は `GROQ_PROMPT_GUARD_MODEL` を空にするか、`aiTools.ts` の `checkPromptInjection` 呼び出しを外してください。
