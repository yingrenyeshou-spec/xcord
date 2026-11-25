# ミュージック改善 夜間ラウンド 2026-11-24 レポート

- 指示：ユーザー指示 2026-11-24 02:11 JST「今夜6時間でミュージックを進める」。コーディネーター制で3班に分業。
- **プッシュ・デプロイなし**（朝、ユーザーが起きてから親がまとめて送る）。
- 作業コピー：`~/workspace/xcord-impl/repo`。音楽関連のみ触った。Q5 アカウント同期には触れていない（未決定のため）。

## 実装内容

### 1. ラジオ機能の UI（M-2＋M-3）
- `src/lib/musicRadio.ts`（新規・223行）：`buildRadioQueue(seedSongId, targetCount=50)`（シード曲を先頭に置き、`buildAutoplayQueue` を種を変えて繰り返し呼び、重複を除いて50曲まで。同アーティスト優先→人気曲→未聴取の曲→ライブラリ順。全曲 `isMusicSongPlayable` で判定）、`buildArtistRadioQueue(artistId, targetCount=50)`（そのアーティストの曲を先頭に並べ、足りない分を `buildAutoplayQueue` で補う）。ラジオ状態の保存・読込（localStorage キー `xcord:music:radio`、`{ seedSongId, seedArtistId, kind: "song" | "artist", startedAt}`）。無限継続は既存の自動再生に任せ、エンジン（`illitBgm.ts`）は未変更。
- `src/components/MusicRadio.tsx`（新規・107行）：`RadioSongButton`（曲行用）、`RadioSongButtonWide`（曲カード用）、`RadioArtistButton`（「このアーティストでラジオ」）、`MusicRadioStation`（シード曲名／アーティスト名＋「ラジオ再生中」＋停止ボタン。停止はステーション表示を消すだけで再生中のキューは止めない）。M-3「この曲が好きなら」はこのラジオボタンで兼ねている。
- `src/app/(main)/music/page.tsx`：曲行3か所にラジオボタンを追加（アルバムまとめの曲行、プレイリストの曲行、フラット表示の曲カード）、アーティスト選択時の説明文の横に「このアーティストでラジオ」、おすすめシェルフの直上に現在のステーション表示。ラジオ開始は `buildRadioQueue` → `playSongs(queue, seedId)`。`fromStart: true`（曲を選んだら必ず頭から再生）は維持。

### 2. 再生イベントログ（M-4 の前提）
- `src/lib/musicPlayLog.ts`（新規・実装済み）：append-only イベント列 `{ v: 1, songId, at, kind, playedMs?}` を localStorage（キー `xcord:music:play-events`）に保存。kind は `play`（再生開始）・`skip`（15秒以内に次へ）・`complete`（最後まで再生）。最大 5000 件で古いものから切り捨て。壊れた JSON は `[]`、壊れた要素だけ落として有効なものは残す。SSR ガードは `musicDiscovery.ts` と同じ流儀。`recordPlayEvent` は `recordMusicPlay` と同じ 30 秒ガード。`loadSkipCounts()`（曲ごとのスキップ回数＋最終スキップ時刻）、`getPlayLogStats()`（総イベント数・最初のイベント時刻＝記録開始日・直近30日分の日別再生数・直近30日の再生回数上位10曲）、`clearPlayLog()`。将来の DB 同期を見据えた安定形（`v: 1`）。
- `src/components/GlobalMusicMiniPlayer.tsx`：呼び出しのみ追加（再生挙動・音量・キュー・自動再生・UI の変更なし）。play は既存 `refresh()` 内の `recordMusicPlay` 直後に `recordPlayEvent`。skip は「次へ／前へ」ボタンと Media Session の操作時刻フラグを立て、曲の切り替わりを `refresh()` で観測したときに記録（`prevIllitSong` はキュー先頭では同曲を頭出しするため、ハンドラ側で即記録すると誤って skip になるため。フラグは3秒で失効）。complete はユーザー操作フラグなしの曲切り替わり＋直前観測位置が終端2秒以内なら記録（リピート・キュー終了で停止の場合も同様）。
- **集計は記録開始日からしかできない**（過去分は復元できない）。イヤーラップ本体の UI は今回の対象外（ログの仕組みまで）。

### 3. おすすめエンジン v2 の残り（M-1）
- `src/lib/musicDiscovery.ts`：`decayedPlayCount(entry, now)` を追加（`count * 0.5^((now - lastPlayedAt) / 14日)`、半減期14日。再設計書 §4.2 通り。`PlayHistory` の形は変更なし）。`buildRecommendations` の (1) を生 count 順→減衰付きスコア順に、(2) を減衰付きアーティスト合計順に変更。多様性キャップ（1アーティスト最大2件）と理由の具体化は維持。戻り値 `RecommendedSong[]`（最大10件）は変更なし。
- スキップ減点：`loadSkipCounts()`（`musicPlayLog.ts`）を import。直近30日で2回以上スキップされた曲は `push()` で除外、1回なら §4.2 スコアで -1.0 減点。
- §4.2 のスコア式を `scoreSong()` として実装（`2.0*decayed + 1.5*favArtist + 1.0*sameArtist + 0.8*sameAlbum + 0.5*similarTempoKey + 0.5*isNew + 0.8*brightCatchy - 1.0*skipped`）。BPM・キー類似度 `similarTempoKeyScore`（BPM差10以内 +0.3、キー一致 +0.2）。明るくキャッチー判定 `isBrightCatchy()` は IVE「Looks Can Kill」・H2H「ICONIC HEART」等12曲の指定＋明るい系統アーティストかつ BPM 110 以上。

### 4. パーソナライズドミックスの土台（M-5）
- `src/lib/musicDiscovery.ts`：`buildWeeklyDiscoveryMix()`（30曲、未再生・低再生を中心に発見スコア＋多様性キャップ2件／アーティスト。キャップで足りなければキャップ無しで補完）、`buildFavoritesMix()`（20曲、お気に入りそのもの→§4.2 スコア順で補完→人気曲で補完）。
- `src/lib/musicLibrary.ts`：ミックス保存 `saveMusicMix(name, songIds)`・`loadMusicMixes()`・`deleteMusicMix(name)`、キー `xcord:music:mixes`（`SavedMusicMix` 型＋`MUSIC_MIXES_KEY` を export）。既存関数は無変更。同名は上書き、存在しない曲・重複・空名は除去、最大20ミックス。`illitPlaylists.ts` には触れていない。
- `src/components/MusicMixes.tsx`（新規）：2つのミックスのカード一覧（名前・曲数・説明・冒頭3曲プレビュー・再生ボタン・作り直すボタン）。保存済みが両方あればそれを使い、無ければ生成して保存。再生は `playIllitQueue(ids, 0, { fromStart: true})`（頭から再生）。
- `src/components/MusicNowPlaying.tsx`：プレイヤーモードの下部に `<MusicMixes compact />` のセクションを追加。既存の3モード（プレイヤー／歌詞／キュー）は無変更。再生後は500msポーリングで表示中の曲が追従。
- **コーディネーター配線**：`MusicMixes` の /music ページへの組み込みはおすすめ班の報告時点では未実施だった（`page.tsx` はラジオ班が同時作業中だったため）。コーディネーターが後から `src/app/(main)/music/page.tsx` に組み込んだ：おすすめシェルフの直後・人気の曲セクションの直前に `!favView &&!selectedPlaylist &&!query.trim()` の条件でカード表示。import 追加のみで既存ロジックは触っていない。

## 変更ファイル（9件）
| ファイル | 内容 |
|---|---|
| `src/lib/musicRadio.ts`（新規） | ラジオキュー生成＋ステーション保存 |
| `src/components/MusicRadio.tsx`（新規） | ラジオ開始・停止 UI |
| `src/lib/musicPlayLog.ts`（新規） | 再生イベントログ＋スキップ集計＋統計 |
| `src/lib/musicDiscovery.ts` | 減衰付きスコア・スキップ減点・ミックス生成 |
| `src/lib/musicLibrary.ts` | ミックス保存・読込・削除 |
| `src/components/MusicMixes.tsx`（新規） | ミックス一覧 UI |
| `src/app/(main)/music/page.tsx` | ラジオボタン＋ステーション表示＋ミックスカード配線 |
| `src/components/GlobalMusicMiniPlayer.tsx` | ログ記録フックのみ |
| `src/components/MusicNowPlaying.tsx` | ミックスセクション追加 |

触っていないもの：`src/lib/illitBgm.ts`（エンジン）、`src/lib/illitPlaylists.ts`、リズム／ファイター／マリオ／ガーティック／ホーム／投稿系。音源の再エンコード・音質変更なし。YouTube埋め込みなし。Q5 アカウント同期は未着手。

## 検証結果

| 検証 | 結果 |
|---|---|
| ラジオのキュー生成プローブ | **61/61**（50曲・重複なし・先頭がシード曲・全曲再生可能・同アーティスト先頭連続・再生不可シードでも50曲・アーティストラジオ・ステーション保存の往復。ライブラリ全299曲中、再生可能298曲・再生不可1曲 `newjeans-new-jeans`） |
| ログのプローブ | **33/33**（記録→読込・30秒ガード・壊れたJSON／要素・上限切り捨て 5010件→5000件・スキップ集計・統計・空の統計・clear・SSRガード） |
| おすすめ・ミックスのプローブ | **39/39**（減衰 10回→直後10／14日前5／28日前2.5／60日前≈0.51、スキップ判定 30日以内2回→除外、ミックス 30件／20件・重複なし・全曲再生可能、ミックス保存の上書き・削除、スコア式スポットチェック） |
| プローブ合計 | **133/133** |
| `npx tsc --noEmit --incremental false`（フル） | **0件**（コーディネーターが最後に1回実行。`/tmp/music-night-tsc.log` は0バイト。ただし各班の実行時は OOM（exit 137）で何度も中断されており、ラジオ班は `NODE_OPTIONS=--max-old-space-size=2560` で約433秒かけて完了） |
| `next build` | **未完了（未検証）**。2回試行し2回ともビルド開始前に SIGTERM で終了。原因はマシンのビルドキュー逼迫：他班（ガーティック・マリオ・リズム・0306）のビルド4件が同じ `flock /tmp/xcord-build.lock` に並んでおり、ガーティックのビルドが長時間実行中のままキューが進まなかった。1回目は tsc 通過後にビルド開始直後で終了（exit 143、31分経過）、2回目はロック待ちのまま71分経過で SIGTERM（CPU 使用はほぼ0＝ビルド自体は始まっていない）。**朝、マシンが空いたタイミングで `flock /tmp/xcord-build.lock` 付きの `next build` を1回だけ実行して確認すること。プッシュ前の再確認は必須。** |

## 未完了・未検証のもの
- **実機再生確認は未検証**（3班ともブラウザ操作ができないため）。ラジオ再生・ミックス再生ボタン→キュー再生→ミニプレイヤー表示・ログ記録の実機確認はしていない。
- **スキップ除外のエンドツーエンド確認は未検証**：おすすめ班のプローブは純粋関数レベルで、実施時は `loadSkipCounts()` がまだスタブ（常に `{}`）だった。ログ班の実装はその後に完了しているため、実際にスキップした曲がおすすめ・ミックスから外れることの確認が残る。
- **complete の検出は状態観測による推論**：timeupdate（約4Hz）の最終観測位置が終端2秒以内であることに依存。終端近くから手動で頭にシークした場合に complete と誤認する可能性がある（実害は小さいと判断し、無理な実装はしていない）。
- **skip の未カバー範囲**：/music ページ本体のプレイヤーバー、フルスクリーン再生（MusicNowPlaying）、キューパネルからの「次へ」はミニプレイヤーのフックではスキップとして区別できない（切り替わり自体は観測できるが、終端近くで押された場合は complete と誤認する可能性がある）。
- **イヤーラップ本体の UI は未着手**（ログの仕組みまで。集計は記録開始日からしかできない）。
- **Q5 アカウント同期は未着手**（未決定のため）。
- **`next build` は未完了**（上記の通り。朝に1回だけ実行して確認すること）。

## 親への申し送り
- プッシュはしていない。朝のプッシュ前に `next build`（flock 直列化、`.next` 削除してクリーン実行）を1回だけ実行し、通れば9ファイルをまとめて1回で送れる（合計サイズは要確認。3MB上限に注意）。
- 各班の報告は子エージェントの完了ハンドオフに全文ある（プローブの内訳・tsc の OOM 経緯を含む）。
- 監査の残り（M-6 以降の P2・P3 項目：スリープタイマー、共有・ディープリンク、キュー保存、最近の検索、クロスフェード、音質選択、音量正規化、イコライザー、類似アーティスト、クレジット、チャート、歌詞翻訳など）は今回の対象外。次回の夜間ラウンドの候補。
