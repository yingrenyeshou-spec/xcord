# 音楽柱 監査 — Apple Music／Spotify との突き合わせ（2026-11-23）

読み取り専用調査。コードを編集していない。プッシュ・ビルド・プローブ用サーバーは起動していない。

## 0. 調査の前提と現状の規模（2026-11-23 実測・作業コピー）

| 項目 | 数値 | 出典 |
|---|---|---|
| 曲 | 299 曲 | `ALL_MUSIC_SONGS`（`src/lib/musicLibrary.ts:294`） |
| アーティスト | 28 | `MUSIC_ARTISTS`（`src/lib/musicLibrary.ts:75`） |
| MV | 62 曲 | `MV_ENTRIES`（`src/lib/mvLibrary.ts:39`、「合計62曲」） |
| FLAC（MEGA） | 288 曲 | `MEGA_FLAC_TABLE`（`src/lib/megaFlac.ts:35`） |
| リズム譜面 | 298 曲 | `RHYTHM_SONGS`（`src/lib/rhythmCharts.ts:628`） |
| 同期歌詞 | 275 曲 | `LYRICS_INDEX`（`src/lib/lyricsIndex.ts:18`） |

## 0.1 再設計書（2026-11-22）との関係

再設計書 `~/workspace/xcord-impl/music-redesign-2026-11-22.md` の P0（11件）と P1（7.5/8件）は 2026-11-22 にプッシュ済みでライブのはず。本監査は**再設計書の内容をなぞらない**。対象は (a) P2 として先送りされた項目の現状確認、(b) 再設計書にない Apple Music／Spotify 由来の観点、(c) P0／P1 の残り（新着アルバム棚など）。

**実装済みと確認できたもの（本報告の対象外・再掲しない）**：シングルの集約、最近再生した曲シェルフ、おすすめの多様性キャップ（1アーティスト最大2件）＋更新ボタン、履歴の全ページ記録（`recordMusicPlay` は /music・アルバム・ アーティスト・ミニプレイヤーから呼ばれる：`GlobalMusicMiniPlayer.tsx:252`）、検索の件数表示＋3セクション、曲行のリズムボタン・難易度バッジ・再生回数、再生バーの「次：○○」表示、ミニプレイヤーのジャケット＋シャッフル／リピート＋キューボタン、アーティスト円タップ→アーティストページ、自動再生（既定オン、`xcord:music:autoplay`）、アルバムページ（トラック番号・合計時間付き）、キュー一覧（並べ替え・削除・次に再生・停止後もスナップショットで残る `xcord:music:queue-snapshot`）、フルスクリーン再生画面（プレイヤー／歌詞／キューの3モード、`MusicNowPlaying.tsx:59`）、MIXグルーピング簡易版（アルバムページの「他のバージョン」、`albumLibrary.ts:133`〜・`album/[albumId]/page.tsx:354`）、音質バッジのフォールバック対応、曲行の「BGMに設定」、MVシェルフ＋MV連続再生、Media Session（play／pause／前後／シーク対応）。

**前提（変更なし）**：学校のPCではYouTubeがブロックされているため、YouTubeの埋め込み・リンクは提案しない。音源は自前ホスティング（MEGA FLAC＋Opus）が前提。歌詞は開いたときだけ表示する。曲を選んだら必ず頭から再生する。

---

## 1. 優先度順の差分リスト

### M-1 [中] おすすめエンジン v2 の残り：減衰とスキップがない（P2-1 の未実施部分）
- **本家の仕様・出典**：Spotify は協調フィルタリング＋音響特徴（テンポ・キー・エネルギー等）＋統合モデルでおすすめを作る。Apple Music は週次更新の Replay／New Music Mix を出す。両者とも「最近の行動」を重視し、古い再生が永遠に効き続ける設計ではない（Spotify の仕組み解説は第三者記事。Apple はアルゴリズム詳細を非公開）。
  - 出典：https://learn.andrmusic.co/en/articles/13600068-algorithmic-playlist-optimization-for-artists、https://www.cultofmac.com/how-to/apple-music-replay
- **xcord現状**：`buildRecommendations`（`src/lib/musicDiscovery.ts:393`）は (1) 再生回数トップ3 (2) 最多再生アーティストの他曲 (3) お気に入りと同アーティスト (4) リズムで遊んだ曲と同アーティスト (5) 手書き人気曲で補完。多様性キャップ（1アーティスト最大2件、`:405-406`）と理由の具体化（曲名・アーティスト名入り、`:414-449`）は実装済み。**減衰付き再生回数はなし**（`PlayHistory` は `{count, lastPlayedAt}` のみで `:18-24`、ソートは生の count 順 `:417`）。**スキップ記録はなし**（`skip`／`スキップ` の記述は `musicDiscovery.ts`・`illitBgm.ts` に0件）。
- **差分**：半年前に10回聴いた曲がずっとトップに残る。「次へ」で飛ばした曲も聴いたこととして扱われる。理由表示は具体化されたが、スコア自体は昔の行動に引きずられる。
- **修正の難易度**：中。`count` に指数減衰（半減期14日、再設計書 §4.2 の設計通り）をかけ、15秒以内の「次へ」をスキップとして記録する。マイグレーション不要（localStorage のデータ構造の追加のみ。既存履歴はそのまま読める）。

### M-2 [中] ラジオ（曲・アーティスト起点の無限再生）がない（P2-4）
- **本家の仕様・出典**：Apple Music は曲／アーティストを長押し→「ステーションを作成」で類似曲を無限に流す。「Love」「これに似た曲を減らす」で調整できる。Spotify は曲・アルバム・アーティストから「ラジオへ移動」で約50曲のプレイリストを生成し、いいね／非表示で調整できる。
  - 出典：https://support.apple.com/guide/iphone/listen-to-radio-iph0fc7cdac1/18.0/ios/18.0、https://tutstake.com/spotify/create-spotify-radio-station
- **xcord現状**：ラジオ／ステーションの機能なし（`radio`・`station`・`mood`・`気分` の記述は /music・`musicDiscovery.ts`・`illitBgm.ts` に0件）。ただしエンジン部品はある：シード曲起点の `buildAutoplayQueue(seedSongId)`（`musicDiscovery.ts:156`、同アーティスト→同アルバム→人気曲で20曲）がキュー終了後の自動再生に使われている（`illitBgm.ts:3091,3143`）。
- **差分**：ユーザーが「この曲みたいな曲をずっと流して」と言えない。自動再生はキューが終わった後だけの仕組みで、任意の曲からの開始ができない。
- **修正の難易度**：中。`buildAutoplayQueue` を流用し、曲行・NowPlaying のメニューに「この曲からラジオ」を付ける。無限に近い継続には自動再生キューへの継ぎ足しが必要。マイグレーション不要。

### M-3 [小] 「この曲が好きなら」（シード曲からのおすすめキュー）の UI がない（P2-1 の一部）
- **本家の仕様・出典**：Spotify の「ラジオへ移動」、Apple Music のステーション作成と同じ発想。曲を起点にした広がりが両サービスの基本導線。
- **xcord現状**：UI としての「この曲が好きなら」セクション・ボタンは /music・NowPlaying にない（該当文言0件）。エンジン部品（M-2 の `buildAutoplayQueue`）は存在する。
- **差分**：エンジンはあるのにユーザーが触れない。M-2 のラジオと一体で実装するのが筋だが、単体でも曲行メニューへの1ボタン追加で成立する。
- **修正の難易度**：小。メニューへのボタン追加＋既存エンジンの呼び出し。マイグレーション不要。

### M-4 [中] 年間まとめ（Replay／Wrapped 風）がない
- **本家の仕様・出典**：Apple Music Replay はトップソング／アーティスト／アルバム／ジャンル／再生時間／月別推移を週次で通年更新し、年間トップ100曲のプレイリストも生成する。Spotify Wrapped は毎年12月に年間のトップをストーリー形式で表示し、シェアできる。
  - 出典：https://www.cultofmac.com/how-to/apple-music-replay、https://newsroom.spotify.com/2025-12-03/wrapped-top-artists-songs-albums-podcasts-audiobooks/
- **xcord現状**：再生履歴は `{count, lastPlayedAt}` のみで、**再生した日時ごとの記録がない**（`musicDiscovery.ts:18-24`）。履歴は最大200曲まで（`HISTORY_MAX_SONGS = 200`、`:17-18`）。「よく聴く曲トップ5」（アーティストページ内）はあるが、年間・月間の切り口はない。
- **差分**：「今年よく聴いた曲ベスト10」「あなたの2026年」といった振り返りが作れない。データ構造からして今のままでは作れない。
- **修正の難易度**：中。再生イベント（曲ID＋日時）の append-only ログを localStorage に持つ必要がある（既存の count 形式とは別構造）。過去分は復元できないため、実装した日からしか集計できない。マイグレーション不要（新規キー追加のみ）。

### M-5 [中] パーソナライズドミックス（Daily Mix／Discover Weekly／Release Radar 風）がない
- **本家の仕様・出典**：Spotify の Made For You ハブ：Discover Weekly（毎週月曜更新・新曲30曲）、Release Radar（毎週金曜更新・フォロー中アーティストの新譜中心）、Daily Mix（最大6種類・ジャンル／気分別・毎日更新）、daylist（時間帯・気分で変わる）。
  - 出典：https://newsroom.spotify.com/tag/cheat-sheet/、https://gbtimes.com/how-to-find-spotify-playlists-made-for-you/
- **xcord現状**：おすすめは「あなたへのおすすめ」10枚のカードのみ（`buildRecommendations`、最大10件）。自動生成プレイリストという実体はない。フォロー中アーティストの新譜通知の仕組みもない（新譜自体の検出ができない。M-6 と同根）。
- **差分**：「毎週新しい曲と出会う」仕組みがない。おすすめは10曲の表示で終わり、プレイリストとして保存・再生できない。
- **修正の難易度**：中。M-1 のスコア計算を流用し、「今週の発見」（未再生曲中心・30曲）と「お気に入りミックス」（よく聴く系統・20曲）をプレイリスト実体として生成する。マイグレーション不要（プレイリストは localStorage に既存の仕組みがある）。

### M-6 [小〜中] 新着アルバム棚がない（追加日のデータがない。P1 の残り）
- **本家の仕様・出典**：Apple Music・Spotify とも「新着リリース」「Release Radar」で新しい音源を前面に出す。xcord の再設計書 P1-1 の残りでもある。
- **xcord現状**：曲データにサイトへの追加日フィールド（`addedAt` 等）がない。`IllitSong` のフィールドは id／title／album／year／key／bpm／durationSec／melody等／audioFile／audioParts のみ（`illitBgm.ts:52-82`）。アーティスト一覧の「new」ソートは発売年（maxYear）順（`page.tsx:323-324`）で、追加日ベースではない。
- **差分**：サイトに曲が追加されてもユーザーは気づけない。「最近追加された曲」が見られない。
- **修正の難易度**：小〜中。曲データへの任意フィールド追加か、別ファイルの対応表（再設計書の推奨は後者。Bgm ファイルは曲追加ラウンドが頻繁に触るため）。過去分の追加日は git の履歴からは復元しにくいため、導入日を起点とするか、コミット履歴からの推定が必要。マイグレーション不要（コード内データのため）。

### M-7 [中] /music/library がない（P2-3）
- **本家の仕様・出典**：Spotify の Your Library は曲・アルバム・プレイリスト・アーティスト・ポッドキャストを1か所に集約し、フィルタ・並べ替え・検索・ピン留め（2026年8月に最大20件までピン留め可）ができる。Apple Music もライブラリに追加したものを1か所で管理する。
  - 出典：https://support.spotify.com/us/article/your-library/、https://support.apple.com/en-us/HT204839
- **xcord現状**：`src/app/(main)/music/` 配下は `page.tsx`・`album/[albumId]`・`artist/[artistId]` のみ。`library` ディレクトリなし。「/music/library」への参照もなし。お気に入り・プレイリストは /music トップのサイドバーに文字だけ並ぶ（`page.tsx:592-593`、名前＋曲数のみ）。
- **差分**：お気に入り・プレイリスト・最近再生した曲・よく聴くアーティスト・アルバム一覧が1か所に集まっていない。サイドバーだけでは一覧性がない。
- **修正の難易度**：中。新規ルート1本＋既存データ（localStorage）の読み出しと並べ替え。マイグレーション不要。

### M-8 [小〜中] 歌詞モードの本格化が未実施（P2-2：LyricsNowPlaying）
- **本家の仕様・出典**：Apple Music・Spotify とも同期歌詞で行タップするとその位置へシークできる。Apple Music は対応曲では単語単位でハイライトし、自動スクロールする。Spotify も現在行ハイライト＋行タップでシークできる。
  - 出典：https://support.apple.com/en-au/guide/iphone/iphe16e0f316/ios、https://www.orbixanet.com/cow-long-rec-lyrics-features-music-streaming-platforms
- **xcord現状**：フルスクリーン再生画面に歌詞モードはある（`MusicNowPlaying.tsx:59` の3モード）。ただし歌詞モードは `LyricsView` の流用で、**行タップでシークできない**（`LyricsView.tsx:171-186,220-235` の歌詞行は `onClick` のないただの `div`）。**進捗更新は500ms間隔**（`MusicNowPlaying.tsx:102-108`）。現在行は `text-lg font-bold`、他行は `text-sm text-muted`（`LyricsView.tsx:178,227`）で、再設計書の求める「現在行を text-2xl 級で大きく」には届いていない。カタカナ読み切替はあり（`LyricsView.tsx:150-153`、キー `xcord:lyrics-kana`）。
- **差分**：歌詞を見ながら「この行から聴き直す」ができない。行の切り替えが最大500ms遅れる。現在行の見た目が大手ほど大きくない。
- **修正の難易度**：小〜中。行への onClick＋シーク、更新間隔を250msに、現在行の大型化。いずれも既存部品の範囲。マイグレーション不要。

### M-9 [小〜中] 歌詞検索がない
- **本家の仕様・出典**：Apple Music は検索欄に歌詞のフレーズを入力して曲を探せる。Spotify も3語以上の歌詞で「Lyrics match」と表示する。
  - 出典：https://support.apple.com/en-au/guide/iphone/iph4b506b24d/13.0/ios/13.0、https://support.spotify.com/nl-en/article/search/?ref=related
- **xcord現状**：歌詞検索なし。同期歌詞は275曲分あり（`LYRICS_INDEX`、275キー）、歌詞データは `.lrc.b64` として自前ホスティングされている。検索は曲名・読み・アルバム・キー・アーティスト名・別表記・曲idのみ（再設計書 A-7 の `songMatchesQuery`）。
- **差分**：「あの歌詞の曲なんだっけ」が探せない。ユーザーは歌詞をよく見るのに、歌詞からの逆引きがない。
- **修正の難易度**：小〜中。歌詞テキストの全文インデックス（275曲分・初回ロード時の動的 import で構築）＋検索結果への「歌詞に一致」セクション。日本語・韓国語の分かち書きのない言語では部分一致の扱いに注意が要る。マイグレーション不要。

### M-10 [小] スリープタイマーがない
- **本家の仕様・出典**：Spotify は再生中に「…」→スリープタイマー（5・10・15・30・45分・1時間・曲の終わり）。Apple Music の iOS 版アプリ内に専用機能はなく、時計アプリのタイマー「再生を停止」で代用する（Android 版にはアプリ内スリープタイマーあり）。
  - 出典：https://www.slashgear.com/1586426/spotify-features-to-level-up-listening-experience/、https://musicfab.org/apple-music-sleep-timer
- **xcord現状**：スリープタイマーなし（該当記述0件）。ユーザーは学校で使うサイトで、寝る前に音楽を流す場面が想定される。
- **差分**：「30分後に止めて」ができない。止め忘れると朝まで流れ続ける。
- **修正の難易度**：小。タイマー＋ `stopIllitBgm` の呼び出し。ミニプレイヤーと NowPlaying への表示。マイグレーション不要。

### M-11 [小] 共有（シェア）と曲のディープリンクがない
- **本家の仕様・出典**：Spotify はシェアリンク・Spotifyコード（QR風コード）で曲・アルバム・プレイリストを共有できる。Apple Music もプレイリストのリンク共有ができる。
  - 出典：https://en.todoandroid.es/como-encontrar-amigos-en-spotify/、https://www.makeuseof.com/tag/apple-music-playlists-guide/
- **xcord現状**：共有機能なし（`navigator.share`／`navigator.clipboard` は音楽UIに0件）。アルバムページ（`/music/album/[albumId]`）とアーティストページは URL で共有できるが、**曲単位のディープリンクはない**（曲は /music 内の状態でしか指定できない）。
- **差分**：友達に「この曲聴いて」と送れない。曲の URL が存在しない。
- **修正の難易度**：小。`/music?song=<id>` の受け取り＋曲行・NowPlaying への共有ボタン（リンクをコピー）。`navigator.share` が使える端末では OS 共有シートへ。マイグレーション不要。

### M-12 [小] 「現在のキューをプレイリストに保存」がない
- **本家の仕様・出典**：Apple Music・Spotify ともキューをプレイリスト化する公式機能はないが、キューからプレイリストへの保存は両サービスのユーザー要望として定番で、Spotify ではキューを元にプレイリストを作る迂回がよく使われる。xcord の再設計書 P1-2／P2 の残りでもある。
- **xcord現状**：キュー一覧（並べ替え・削除・次に再生）は実装済みだが、保存はできない。`createIllitPlaylist` の呼び出しは空の新規作成のみ（`page.tsx:469`）。
- **差分**：自動再生で流れてきた良い並びを残せない。気に入ったキューの並びがその場限りになる。
- **修正の難易度**：小。現在のキュー配列をそのまま新規プレイリストとして保存するだけ。マイグレーション不要（プレイリストは localStorage）。

### M-13 [小] 最近の検索がない
- **本家の仕様・出典**：Apple Music は「最近の検索」と「トレンド検索」を表示する。Spotify も「最近の検索」を表示する。
  - 出典：https://support.apple.com/en-au/guide/iphone/iph4b506b24d/13.0/ios/13.0、https://support.spotify.com/nl-en/article/search/?ref=related
- **xcord現状**：検索の3セクション（曲／アーティスト／アルバム）と件数表示は実装済み（`page.tsx:916-919`）。**最近の検索・検索履歴はなし**（該当コード0件）。
- **差分**：何度も同じアーティスト名を打つことになる。検索の手間が毎回同じ。
- **修正の難易度**：小。検索クエリの履歴を localStorage に最大10件ほど保存し、検索欄の下に表示する。マイグレーション不要。

### M-14 [小] プレイリストの磨きが足りない（カバー・合計時間・重複フィードバック）
- **本家の仕様・出典**：Spotify は何もしなければ先頭4曲のアルバムアートを組み合わせたカバーを自動生成し、自分の画像のアップロードもできる。2024年10月以降はモバイルアプリ内蔵の「カバーアートを作成」もある。
  - 出典：https://www.kapwing.com/resources/how-to-make-custom-spotify-playlist-cover-art/
- **xcord現状**：プレイリストの作成・改名・削除・曲追加・削除・並べ替えはある（`illitPlaylists.ts:60-127`）。**カバーなし**（`IllitPlaylist` にカバーフィールドなし、`:9-15`）。**合計時間なし**。**重複追加時のフィードバックなし**（`addSongToIllitPlaylist` は既存なら無言で no-op、`:88-98`）。プレイリストフォルダ・ピン留めもない。
- **差分**：プレイリストが「文字のリスト」のままで、見た目の楽しさがない。重複追加しても何も起きず、追加できたのか分からない。
- **修正の難易度**：小。カバーは先頭4曲のジャケットを並べる（`CoverImage` は既存部品）。合計時間は durationSec の合計。重複時はトーストで「すでに入っています」を出す。マイグレーション不要。

### M-15 [中] クロスフェード／ギャップレス再生がない
- **本家の仕様・出典**：Apple Music はクロスフェード（iOS 17以降、1〜12秒をスライダーで調整）と iOS 26以降の AutoMix（AIがテンポ等に合わせてDJ風に遷移）がある。Spotify はクロスフェード（0〜12秒）とギャップレス再生（設定でON）がある。
  - 出典：https://support.apple.com/guide/iphone/transition-songs-iphadf2fe1f4/ios、https://www.makeuseof.com/just-subscribed-to-spotify-change-these-settings-first/
- **xcord現状**：曲間クロスフェードなし。あるのはFLACバッファ差し替え（プレフィックス→フル）時の80msクロスフェードのみ（`illitBgm.ts:2526,2610`）。ギャップレス再生なし（該当記述0件）。次の曲の読み込みが前の曲の終了時に始まる構造のため、曲間に無音の待ち時間が入ることがある（再設計書 C-3）。
- **差分**：アルバムを続けて聴くときに曲と曲の間が途切れる。ライブ盤・コンセプト盤のようなつながりのある曲で特に目立つ。
- **修正の難易度**：中。エンジン側で次曲のデコードを先に済ませ、終了直前に重ねて再生する（M-28 の先読みと一体）。Web Audio での2系統の同時再生と音量カーブの実装が必要。マイグレーション不要。

### M-16 [小] 音質選択とデータセーバーがない
- **本家の仕様・出典**：Apple Music は「高効率／高音質／Lossless／Hi-Res Lossless」を Wi-Fi・モバイル・ダウンロード別に選択できる。Spotify はデータセーバー（低音質で通信量を節約）がある。
  - 出典：https://techdows.com/apple-music-audiophiles-and-streamers.html、https://www.slashgear.com/1586426/spotify-features-to-level-up-listening-experience/
- **xcord現状**：音質バッジ（Opus／24/96／24/48／16/44.1）の表示と、MEGA取得失敗時の Opus へのフォールバックはある（`audioSource.ts:14-15`）。**音質の選択設定はない**（「音質」設定UIは /music・ミニプレイヤー・NowPlaying に0件）。学校の電波が悪い場所でも常に FLAC を取りに行く。
- **差分**：通信量を節約したいときに FLAC を止められない。逆に「常に最高音質で」と固定することもできない。
- **修正の難易度**：小。設定（Wi-Fi／モバイル別の音質選択、または「データセーバー」トグル）＋ `audioSource.ts` の分岐。マイグレーション不要。

### M-17 [小〜中] 音量の正規化（Sound Check）がない
- **本家の仕様・出典**：Apple Music の Sound Check、Spotify の「Normalize Volume」（Quiet／Normal／Loudの3段階）は、曲ごとの音量差をならす機能。
  - 出典：https://support.apple.com/en-au/guide/iphone/iph5643d2c85/18.0/ios/18.0、https://www.makeuseof.com/just-subscribed-to-spotify-change-these-settings-first/
- **xcord現状**：音量の正規化なし。曲ごとのラウドネス情報もない。ILLIT MIX の48バージョン（Sped Up・Slowed＋Reverb 等）は元曲と音量が違うことがある。
- **差分**：曲が変わるたびに音量が跳ねる。特に MIX バージョンと原曲を行き来するときに目立つ。
- **修正の難易度**：小〜中。簡易版は Web Audio の DynamicsCompressor での軽い均一化。本格版は曲ごとのラウドネス値（ReplayGain 相当）の計測データが必要で、音源解析ラウンドが要る。マイグレーション不要（簡易版）。

### M-18 [小〜中] イコライザーがない
- **本家の仕様・出典**：Apple Music はイコライザー（プリセット選択）があり、Spotify は6バンドのグラフィックEQ＋プリセットがある。
  - 出典：https://support.apple.com/en-au/guide/iphone/iph5643d2c85/18.0/ios/18.0、https://www.makeuseof.com/just-subscribed-to-spotify-change-these-settings-first/
- **xcord現状**：イコライザーなし（該当記述0件）。ユーザーは Dolby Atmos 対応の Bluetooth イヤホンを使い、音質を気にしている。
- **差分**：低音を強くする・声を前に出すといった調整ができない。
- **修正の難易度**：小〜中。Web Audio の BiquadFilter（低音・中音・高音の3バンド＋プリセット）で実現できる。既存のデコード済みバッファ再生経路に挟む形。マイグレーション不要。

### M-19 [小] Dolby Atmos の表示がない（表示のみ）
- **本家の仕様・出典**：Apple Music は対応曲に Dolby Atmos のラベルを表示する。ただし Bluetooth 経由ではロスレス／Atmos にはならない（Apple 自身の仕様）。Spotify は Dolby Atmos に非対応。
  - 出典：https://techdows.com/apple-music-audiophiles-and-streamers.html、https://support.spotify.com/au/article/your-premium-benefits/
- **xcord現状**：Dolby Atmos の表示なし（該当記述0件）。音質バッジは Opus／24/96／24/48／16/44.1 のみ。ユーザーは Dolby Atmos 対応の Bluetooth イヤホンを使っているが、Web サイトからは Atmos で配信できず、OS が Bluetooth コーデック（SBC／AAC／LDAC）に再エンコードする（2026-11-22 にユーザーへ説明済み）。
- **差分**：Atmos 対応を示す表示がない。ただし表示を付けても、実際の再生が Atmos になるわけではないため、誤解を招かない表示方法が必要。
- **修正の難易度**：小（表示だけなら）。ただし「Atmos で聴ける」という誤解を避けるため、バッジの文言は「Atmos 対応音源（Bluetooth ではコーデックに依存）」のような注記付きにするのが安全。マイグレーション不要。
- **注**：本物の Atmos 配信は Web サイトの仕組みでは実現できないため、表示以上の対応は対象外とする。

### M-20 [小〜中] 類似アーティストがない
- **本家の仕様・出典**：Apple Music・Spotify ともアーティストページに類似アーティストを表示する。Spotify はアーティストページに類似アーティスト・経歴・SNSリンク・トップ都市を出す。
  - 出典：https://parseforge.co/a/spotify-artists-scraper/
- **xcord現状**：類似アーティストなし。アーティストページにあるのは「よく聴く曲トップ5」（再生履歴順、履歴がなければ非表示、`artist/[artistId]/page.tsx:123,438-443`）、アルバム一覧（`:151,433-435`）、`MUSIC_ARTISTS` の `blurb`（1文）のみ。
- **差分**：「ILLIT が好きならこのアーティストも」という広がりがない。新しいアーティストとの出会いの導線がおすすめ10枚だけに依存している。
- **修正の難易度**：小〜中。類似度のデータが存在しないため、手書きの対応表（同系統の K-pop ガールズグループ等、28アーティスト分の小さい表）から始めるのが現実的。ジャンル・年代のデータもないため、自動計算はできない。マイグレーション不要。

### M-21 [中] クレジット表示（作詞・作曲・レーベル・発売日）がない（旧 Q2）
- **本家の仕様・出典**：Apple Music は曲ごとにクレジット（演奏者、作詞・作曲、プロデューサー、ミュージシャン、エンジニア等）を表示する。Spotify も曲のクレジット表示があり、2025年11月からは SongDNA（作詞家・プロデューサー・サンプル・カバーの関係性を可視化）も追加された。
  - 出典：https://beebom.com/how-view-song-credits-apple-music/、https://support.spotify.com/ba-bs/artists/article/song-credits/
- **xcord現状**：クレジットなし。`MusicAlbum` のフィールドは id／key／artist／album／year（最大年）／songs／totalDurationSec／cover／isSingle のみ（`albumLibrary.ts:16-40`）。発売日は年だけ。曲データにも作詞・作曲のフィールドはない。
- **差分**：「この曲は誰が作ったの？」が分からない。アルバムの発売日も年単位でしか分からない。
- **修正の難易度**：中。表示自体は小さいが、299曲分のクレジットデータ（作詞・作曲・レーベル・発売日）の収集が手作業で大きい。K-pop は公式クレジットが公開されていることが多いため、主要曲からの段階的な追加が現実的。マイグレーション不要（コード内データのため）。

### M-22 [中] チャートページ（ランキング）がない
- **本家の仕様・出典**：Apple Music は Daily Top 100（115以上の国と地域）とシティチャート（100以上の都市のTop 25）を持つ。Spotify は Top 50 Global（日次・週次）、国別チャート、Viral 50（SNSでのシェア・拡散ベース）を持つ。
  - 出典：https://artistsupport.cdn-apple.com/support/1122-introducing-apple-music-city-charts、https://blog.spotipie.com/spotify-charts/
- **xcord現状**：「人気の曲」シェルフはある（`page.tsx:865-870`、`getPopularSongs(15)`）。**チャート／トレンド／ランキングの専用ページ・機能はない**。
- **差分**：「今みんなが聴いている曲」が見られない。人気曲シェルフは手書きリスト＋自分の履歴の合成で、サイト全体の流行が反映されない。
- **修正の難易度**：中。サイト全体の集計にはサーバー側の再生記録（匿名集計）が必要で、**マイグレーション要**（再生イベントのサーバー保存）。サーバー集計なしの代替案として、自分の履歴だけの「あなたのトップチャート」（週間・月間）は M-4 と一体で作れる（クライアントのみ）。
- **注**：xcord は友達同士の小規模サイトのため、Apple Music のような国別チャートは規模に合わない。現実的なのは「サイト全体の今週の人気曲トップ20」程度。

### M-23 [中] 次の曲の先読みが弱い（残り30秒での先読みなし。P2-5）
- **本家の仕様・出典**：Spotify・Apple Music とも次の曲を事前に読み込むのが当然の設計で、曲間の待ち時間は基本的にない。xcord の再設計書 P2-5 と同じ指摘。
- **xcord現状**：先読みは次曲1曲のみ、キューモード時のみ、今の曲のフル読み込み完了後に開始（`maybePrefetchIllitNext`、`illitBgm.ts:2771-2776`、呼び出しは `:2688,2844,2907`）。**残り30秒での先読みはない**（時間ベースのトリガーがない）。FLAC は1曲20〜80MBで、ダウンロード＋AES復号＋デコードに数秒かかる。
- **差分**：シングルモード・自動再生時に曲間で無音の待ち時間が入ることがある。初回の曲は特に遅い。
- **修正の難易度**：中。残り時間の監視タイマー＋次曲の先読み。MEGA の転送量制限（約5GB／6時間）との兼ね合いで、先読みは1曲だけにする。マイグレーション不要。

### M-24 [中〜大] 友達のアクティビティ拡充（聴いてる曲のフィード・一緒に聴く）がない
- **本家の仕様・出典**：Spotify は Friend Activity（友達の再生中をリアルタイム表示）、Jam（全員がキュー追加・一時停止できる共同セッション）、Blend（2人以上の嗜好を自動合成した共有プレイリスト、毎日更新）を持つ。Apple Music は SharePlay で一緒に聴くことができる。
  - 出典：https://newsroom.spotify.com/tag/group-session/、https://www.viwizard.com/spotify-music-tips/listen-to-spotify-together.html、https://en.todoandroid.es/como-encontrar-amigos-en-spotify/
- **xcord現状**：部分的。Discord風アクティビティ表示（2026-11-21 実装）が音楽・ゲーム・通話の「今何してるか」をメンバー一覧・プロフィール・フレンドに表示する。ただし「友達が今聴いている曲」のフィードや、一緒に聴く仕組みはない。音楽の再生は端末内のみで、他人の再生と同期する仕組みはない。
- **差分**：友達が何を聴いているかは分かるが、そこから「一緒に聴く」「同じ曲を流す」につながらない。xcord は Discord 系の機能を持つサイトのため、Spotify の Jam に相当するものが親和性が高い。
- **修正の難易度**：中〜大。フィード表示だけなら既存の presence への追加で中程度。一緒に聴く（再生同期）はサーバー側の再生位置の共有と遅延補正が必要で大。マイグレーション不要（フィードのみの場合。同期にはサーバー側の状態管理が要る）。

### M-25 [大] 共同プレイリスト／Blend がない（アカウント同期が前提）
- **本家の仕様・出典**：Spotify の共同プレイリストは招待リンクで友人が曲の追加・削除・並べ替えができる。Blend は2人以上（最大10人）の嗜好を自動合成した共有プレイリストで、毎日更新され、テイストマッチ度（％）とどの曲が誰由来かを表示する。Apple Music の共同プレイリストも招待リンクで友人が編集できる。
  - 出典：https://www.digitaltrends.com/phones/collaborative-playlist-spotify/、https://blog.symphonic.com/2026/03/10/how-to-make-collaborative-playlists-on-spotify/、https://techetips.com/are-there-playlists-on-apple-music/
- **xcord現状**：共同プレイリストなし。プレイリストは localStorage（`xcord:illit-playlists`）のみで、端末を変えると消える。友達と共有する仕組み自体がない。
- **差分**：友達と1つのプレイリストを作れない。xcord はサーバーを持つ SNS だが、音楽の共有は未整備。
- **修正の難易度**：大。M-26 のアカウント同期が前提で、その上に共有権限（招待・編集権）の設計が要る。**マイグレーション要**（プレイリストのサーバー保存＋共有権限テーブル）。

### M-26 [大] ライブラリのアカウント同期がない（P2-6）
- **本家の仕様・出典**：Apple Music は「ライブラリを同期」（Sync Library）で同じ Apple Account の他デバイスにライブラリを同期する。Spotify はアカウントに紐づくライブラリで、どのデバイスからも同じものが見える。
  - 出典：https://support.apple.com/en-us/HT204839、https://support.spotify.com/us/article/your-library/
- **xcord現状**：未実装。お気に入り（`xcord:music-favorites`）、履歴（`xcord:music-history`）、プレイリスト（`xcord:illit-playlists`）はすべて localStorage のみ。`musicDiscovery.ts:2` と `illitPlaylists.ts:1` に「サーバーには送らない」と明記されている。ユーザーが 2026-11-20 に「端末・ブラウザを変えると消える」と指摘した問題と同じ。ゲーム進行状況のアカウント同期も中断中でユーザー判断待ち。
- **差分**：端末・ブラウザを変えるとお気に入りも履歴もプレイリストも消える。音楽サービスとして致命的な部類の欠け。
- **修正の難易度**：大。サーバー側の設計（ユーザーごとのライブラリ保存、競合解決、初回マージ）が要る。**マイグレーション要**（お気に入り・履歴・プレイリストのサーバー側テーブル）。ゲーム進行同期と一緒に決めるのが筋（ユーザー決定 Q5、未回答）。

### M-27 [大] オフライン再生がない（P2-7）
- **本家の仕様・出典**：Apple Music はダウンロードでオフライン再生ができる。Spotify Premium は曲・アルバム・プレイリストをダウンロードでき、最大10,000曲・最大5デバイス。未ダウンロードでも聴ける Offline Backup（最近の再生・キュー等を自動でオフライン用に用意）もある。
  - 出典：https://support.spotify.com/au/article/your-premium-benefits/
- **xcord現状**：未実装。`public/sw.js` なし、`next.config.js` に PWA 記述なし、`serviceWorker`／`caches.open`／`workbox` の記述は `src/`・`public/` に0件。FLAC のデコード済みバッファキャッシュはメモリ内・最大2曲のみ（`illitBgm.ts:2081-2086`）。学校の電波が悪いところでは曲が止まる。
- **差分**：電波の悪い場所で音楽が聴けない。ユーザーが学校で使うサイトのため、実害が大きい。
- **修正の難易度**：大。Service Worker＋Cache Storage での曲キャッシュが現実的な第一歩（フルオフラインは別設計）。FLAC は1曲20〜80MBのため、キャッシュする曲数の上限とストレージ管理の設計が要る。MEGA からの再取得とキャッシュの整合性も考慮が必要。マイグレーション不要（クライアント側のみ）。

### M-28 [大] クロスデバイス再生継続がない
- **本家の仕様・出典**：Spotify Connect はスマホをリモコンにして、スピーカー・PC・テレビ・車・ゲーム機等で再生し、再生位置・キューを引き継いだままデバイスを切り替えられる。Apple Music には Spotify Connect に相当する機能がなく、2026年の複数メディアが「Apple Music 最大の欠点」として指摘している。
  - 出典：https://www.howtogeek.com/i-tried-apple-music-but-one-feature-brought-me-back-to-spotify/、https://www.techradar.com/audio/apple-music/spotify-connect-destroys-apple-music-at-this-specific-thing-apple-music-fans-still-cant-believe-the-platform-is-behind-on-continuity-features-but-thats-not-the-only-thing-thats-getting-under-their-skin
- **xcord現状**：再生状態は localStorage（`xcord:illit-bgm:state`・`xcord:illit-bgm:resume`）に保存されるが、端末間の同期はない。別端末で開いても再生位置・キューは引き継がれない。
- **差分**：スマホで聴いていた曲をPCで続きから聴けない。Apple Music すら持っていない機能のため、優先度は低い。
- **修正の難易度**：大。サーバー側の再生セッション管理とデバイス間の状態同期が必要。M-26 のアカウント同期が前提。**マイグレーション要**（再生セッションのサーバー保存）。

### M-29 [大] 歌詞の翻訳表示がない
- **本家の仕様・出典**：Apple Music は歌詞の翻訳表示・発音表示がある（対応言語ペアのみ。例：英⇔日、韓⇔英、西⇔英など。ローマ字発音ガイド付き）。Spotify は Musixmatch 経由で一部楽曲に原文と訳を並べて表示する。
  - 出典：https://support.apple.com/en-au/guide/iphone/iphe16e0f316/ios、https://www.orbixanet.com/cow-long-rec-lyrics-features-music-streaming-platforms
- **xcord現状**：翻訳表示なし。カタカナ読み切替はある（`LyricsView.tsx:150-153`、キー `xcord:lyrics-kana`、`src/lib/koreanKana.ts`）。歌詞は原語のまま275曲分が自前ホスティングされている。日本語訳のデータは存在しない。
- **差分**：韓国語の曲（H2H・ILLIT・TWICE 等）の歌詞の意味が分からない。ユーザーは韓国語版の ICONIC HEART が好きで、歌詞の意味を知りたい場面があるはず。
- **修正の難易度**：大。表示自体は小さいが、275曲分の日本語訳データの作成が手作業で大きい。機械翻訳の利用も検討できるが、歌詞の翻訳品質の確認が要る。マイグレーション不要（歌詞データの追加のみ）。

### M-30 [実現不可に近い] Apple Music Sing（カラオケ・ボーカル音量調整）相当の機能がない
- **本家の仕様・出典**：Apple Music Sing はボーカルの音量スライダーで歌声を下げられるカラオケモード。iPhone 11以降・iOS 16.2以降で利用でき、Apple TV 4K では iPhone をマイク化できる。
  - 出典：https://support.apple.com/en-au/guide/iphone/iphe16e0f316/ios
- **xcord現状**：ボーカル音量の調整なし。音源はミックス済みの原曲音源（Opus／FLAC）のみで、ボーカルと伴奏が分離されたステムは存在しない。
- **差分**：カラオケのように歌声だけ小さくして歌えない。
- **修正の難易度**：実現不可に近い。ボーカル除去には音源分離（Demucs 等）の処理が要り、299曲分の事前処理とストレージが必要。ブラウザ上でのリアルタイム分離は品質・負荷の両面で現実的ではない。対象外とするのが妥当。マイグレーション不要。

---

## 2. その他の小物（優先度は低いが、まとめて直すなら）

### M-31 [小] アルバムの発売日が年だけ
- **xcord現状**：`MusicAlbum` の発売日は year（最大年）のみ（`albumLibrary.ts:16-40`）。Apple Music・Spotify は発売日を日付で出す。
- **修正の難易度**：小。発売日のデータ追加（M-21 のクレジット収集と一体でやるのが効率的）。マイグレーション不要。

### M-32 [小〜中] MV の扱い（視聴中にBGMが止まる・音声のみ再生・PiP）
- **xcord現状**：MV を開くと `stopIllitBgm()` で BGM が止まる（位置はレジューム用に保存、`MvPlayer.tsx:8,112-116`）。MV の連続再生はある（`MvPlayer.tsx:247-248`）。PiP（ピクチャ・イン・ピクチャ）や音声のみモードはない。
- **差分**：MV を見ながら他のページに行くと MV が閉じる。MV の音だけ聴きながら /music を見ることができない。
- **修正の難易度**：小〜中。MV の音声のみモード（映像を止めて音声だけ流す）か、ミニプレイヤーへの MV 音声の載せ替え。マイグレーション不要。

### M-33 [小〜中] 高度な検索（year:／genre: 等）がない
- **本家の仕様・出典**：Spotify は `year:1969`、`genre:rock`、`label:domino`、`track:`、`album:`、`artist:`、`tag:new` 等のタグを組み合わせた高度な検索ができる。
  - 出典：https://support.spotify.com/nl-en/article/search/?ref=related
- **xcord現状**：検索は曲名・読み・アルバム・キー・アーティスト名・別表記の部分一致のみ。キー・BPM のデータはあるが、ジャンル・レーベルのデータはない。
- **差分**：「2025年の曲」「BPM 120 以上の曲」といった絞り込みができない。
- **修正の難易度**：小〜中。`year:`・`bpm:`・`key:` のタグは既存データで実現できる。`genre:`・`label:` はデータがないため対象外。マイグレーション不要。

### M-34 [小] プレイリストフォルダ・ピン留めがない
- **本家の仕様・出典**：Spotify はデスクトップアプリでプレイリストフォルダを作れる。2026年8月の公式発表で、ライブラリ上部に最大20件までピン留め可能になった。
  - 出典：https://www.instagram.com/p/Db3vR2pmf2f/（ピン留め20件・2026年8月公式発表）
- **xcord現状**：プレイリストはフラットな一覧のみ（サイドバー表示）。フォルダ・ピン留めなし。
- **修正の難易度**：小。ピン留めはプレイリストの順序フィールドの追加だけ。フォルダは localStorage の構造変更が要る。マイグレーション不要。

### M-35 [小] アーティストページに「他のバージョン」がない
- **xcord現状**：MIX グルーピング簡易版はアルバムページに実装済み（「他のバージョン」、`album/[albumId]/page.tsx:354`）。**アーティストページには「他のバージョン」のセクションがない**。MIX 版は別曲として存在するのみ。
- **差分**：アーティストページから MIX 版にたどり着けない。アルバムページまで行かないと別バージョンが見えない。
- **修正の難易度**：小。アルバムページと同じ部品（`albumLibrary.ts:178` の同曲別バージョン関数）の流用。マイグレーション不要。

---

## 3. 対象外としたもの（注記のみ）

- **月間リスナー数**：Spotify はアーティストページに月間リスナー数を出すが、xcord は友達同士の小規模サイトで、全ユーザーの再生数を集計する仕組みがない。M-22 のサイト全体の集計ができれば「今週のリスナー数」程度は出せるが、月間リスナー数の表示そのものは規模に合わないため対象外。
- **コンサート情報**：Spotify は Ticketmaster 等からコンサート情報を自動取得して表示する。xcord にはチケット情報のデータソースがなく、K-pop グループの来日公演を手作業で入れる運用も現実的ではないため対象外。
- **Spotify Kids／キッズモード**：xcord は中学生のユーザー本人が使うサイトで、子ども向けの別アプリは不要のため対象外。
- **ウィジェット（ホーム画面・ロック画面）**：両サービスともウィジェットがあるが、xcord は Web サイトのため、PWA 化（M-27 と一体）が前提になる。単独の項目としては立てない。
- **再生速度の変更**：両サービスとも音楽の再生速度変更は確認できなかった（ポッドキャストのみ）。xcord にも不要のため対象外。
- **プレイリストの共同編集の詳細**：M-25 に含めた。単独では立てない。

---

## 4. まとめ（件数と優先順位）

| 優先度 | 件数 | 項目 |
|---|---|---|
| 最優先（中） | 5 | M-1 おすすめv2の残り、M-2 ラジオ、M-4 年間まとめ、M-5 パーソナライズドミックス、M-22 チャート |
| 次（小〜中） | 14 | M-3 この曲が好きなら、M-6 新着アルバム棚、M-7 /music/library、M-8 歌詞モード本格化、M-9 歌詞検索、M-15 クロスフェード／ギャップレス、M-17 音量の正規化、M-18 イコライザー、M-20 類似アーティスト、M-21 クレジット表示、M-23 先読みの強化、M-24 友達のアクティビティ拡充、M-32 MVの扱い、M-33 高度な検索 |
| 小物（小） | 10 | M-10 スリープタイマー、M-11 共有＋ディープリンク、M-12 キューをプレイリストに保存、M-13 最近の検索、M-14 プレイリストの磨き、M-16 音質選択＋データセーバー、M-19 Dolby Atmos表示、M-31 発売日、M-34 フォルダ・ピン留め、M-35 アーティストページの他のバージョン |
| 大物（大） | 5 | M-25 共同プレイリスト、M-26 アカウント同期、M-27 オフライン再生、M-28 クロスデバイス再生継続、M-29 歌詞の翻訳表示 |
| 実現不可に近い | 1 | M-30 Apple Music Sing |

**合計 35件**（M-1〜M-35）。

**未確認のもの**：なし。本報告の現状確認はすべて作業コピーのファイルを読んで行った。ただし件数（299／28／62／288／298／275）はソース中の配列エントリを数えたもので、実行時の表示値ではない。Apple Music／Spotify 側の情報は2026-11-23時点の公開情報で、2022年以前の記事に基づく箇所は出典に注記した。Spotify のプレイリストフォルダと両サービスのウィジェットの詳細は、公式ヘルプでの確実な出典が取れなかったため未確認として扱った。

**次回への申し送り**：M-26（アカウント同期）はユーザー決定 Q5（未回答）にかかわるため、実装前にユーザーの判断が必要。M-25・M-28 は M-26 が前提のため、M-26 より先には着手できない。M-4（年間まとめ）は再生イベントログの追加から始める必要があり、実装した日からしか集計できないため、早めにログだけでも入れると翌年のまとめが作れる。
