# Aurora Design System → xcord 統合メモ

`aurora-design-system.zip` は独立した Vite プロトタイプ (バックエンドなし、~2400行) で、
`xcord` (実運用中の Next.js アプリ、60コンポーネント) と直接マージすることはできませんでした。
そのため、aurora が提案していた「設計思想」を xcord の実コードに移植する形で統合しています。
DB スキーマ・API 契約・既存の見た目や挙動は変更していません。

## 変更したファイル

1. **`src/app/globals.css`**
   - `html.light / .midnight / .ocean / .forest / .rose` の各テーマが、
     `:root` で定義される色関連の変数のうち **一部(5〜6個)しか上書きしていなかった**バグを修正。
     (`--panel-border` や `--surface-glass` が dark 用の値のまま残り、
     ライト系テーマで枠線が消えたりガラス風パネルが濁って見えていた問題)
     → 全テーマで同じ変数セットを完全に上書きするよう書き直しました。
   - body の背景グラデーションが紫/金の固定色で直書きされていた箇所を
     `--aurora-1/2/3` トークンに変数化し、テーマ切替で色相が追従するようにしました。
   - Aurora の 4層トークン思想のうち、既存変数と衝突しない `--p-*` プリミティブ層
     (spacing/motion) と `--role-color` を名前空間を分けて追加しました。
   - メッセージ行が浮かび上がる `msg-arrive` スプリングアニメーションと、
     ロールカラーをアバター周辺に薄く滲ませる `.msg-role-tint` を追加 (`discord-mode.css`)。

2. **`src/lib/uiModeSpec.ts`** (新規)
   - `uiMode` ("discord"/"x"/"hybrid") の分岐が `ServerRail.tsx` / `SidebarNav.tsx` /
     `MobileServerStrip.tsx` に `isX` / `isDiscord` という形でバラバラに書かれていた問題を、
     aurora の `UI_MODE_SPEC` パターンに倣って 1 箇所に集約しました。
   - 値・挙動は完全互換(見た目は一切変わりません)。新モードを足す場合もここに1行足すだけで済みます。

3. **`src/components/ServerRail.tsx` / `SidebarNav.tsx` / `MobileServerStrip.tsx`**
   - 上記 spec を参照するように書き換え。ロジックは同一。

4. **`src/components/Avatar.tsx` / `DiscordMessageRow.tsx`**
   - Aurora の "Ambient Role Tint" を試せるよう、`Avatar` に任意の `roleColor` prop、
     `DiscordMessageRow` の `message.author` に任意の `roleColor` フィールドを追加。
     **未指定の場合は今まで通り何も表示されません**(既存の呼び出し元は無改修で動作)。
     実際にロール色を渡して有効化するには、メッセージ取得箇所で該当ユーザーの
     ロールカラーを `author.roleColor` にセットしてください。

## 意図的にやらなかったこと

- 全60コンポーネントの本格移行(選択したスコープ「基盤 + 主要数点」の範囲外)
- `uiMode` の値自体を aurora の `"aurora"/"focus"/"channel"/"stream"` に変更すること
  (DB の `@default("discord")` や設定画面の選択肢と非互換になるため見送り)
- Aurora 側の `AppShellContext` / `useKeyboardShortcuts` などのフル移植
  (xcord 側は Next.js App Router + サーバー側で uiMode/theme を保持する設計のため、
  そのまま移植すると二重管理になる箇所があり、今回は見送りました)

## 動作確認について

このコンテナには Next.js の依存関係をインストールしていないため `next build` は未実行です。
括弧の対応や変数名の整合性は確認済みですが、実際にビルド・画面確認を行ってください。
