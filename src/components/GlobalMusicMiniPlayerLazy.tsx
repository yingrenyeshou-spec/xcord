"use client";
// LIGHT-2 (2026-11-24 初期ロード削減): GlobalMusicMiniPlayer の遅延読み込み用ラッパー。
// ミニプレイヤーはルートレイアウトに常駐し、musicLibrary (全28アーティストの
// *Bgm メタデータ)・mvLibrary・MvPlayer / MvShelf・MusicQueuePanel・
// LyricsFloat / LyricsView・musicDiscovery 等を静的 import しているため、
// 全ページの初期バンドル (共有チャンク) に入っていた。next/dynamic (ssr: false)
// で別チャンクに分け、ハイドレーション直後に読む。
// 再生開始の体感は遅くならない: 音声エンジン (illitBgm) は IllitBgmPlayer 経由で
// 引き続き静的に読み込まれ、再生・一時停止・キューはエンジン側のシングルトンが
// 持つ。ミニプレイヤーは購読・操作 UI・Media Session 登録だけを担い、
// マウント時の処理 (localStorage 読み・購読開始・履歴記録) は遅れて実行されても
// 再生そのものには影響しない。遅れるのは丸いボタンの表示とロック画面操作の
// 登録がチャンク1回分 (~20-30KB gzip 相当) だけ後になることのみ。
// GlobalMusicMiniPlayer.tsx 本体は音楽ボタン班が編集中のため触らず、
// ここでは読み込み方だけを変える (default export の参照のみ)。
import dynamic from "next/dynamic";

const GlobalMusicMiniPlayer = dynamic(() => import("./GlobalMusicMiniPlayer"), {
  ssr: false,
});

export default function GlobalMusicMiniPlayerLazy() {
  return <GlobalMusicMiniPlayer />;
}
