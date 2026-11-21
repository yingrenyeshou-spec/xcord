// Media Session API 対応フック。
// ロック画面・通知欄・イヤホンのボタン・メディアキーから、再生 / 一時停止 /
// 前の曲 / 次の曲 / シークができるようにし、曲名・アーティスト・アルバム・
// ジャケットを OS 側に表示する。
// 再生エンジン (illitBgm.ts) は触らず、呼び出し側が渡すコールバック経由で
// 操作するだけ。Media Session に未対応のブラウザでは何もしない
// (try/catch で囲み、失敗しても再生自体には影響させない)。
import { useEffect, useRef } from "react";

/** OS 側に表示する曲情報。 */
export interface MusicMediaSessionTrack {
  /** 曲名。 */
  title: string;
  /** アーティスト名。 */
  artist: string;
  /** アルバム / シングル名。 */
  album: string;
  /** ジャケット画像 (public 以下のパス。例: "/illit-audio/magnetic.jpg")。 */
  artworkSrc?: string | null;
}

/** OS 側の操作を再生エンジンへつなぐコールバック群。 */
export interface MusicMediaSessionControls {
  /** 再生 (停止中のみ呼ばれる想定。既に再生中なら何もしなくてよい)。 */
  play: () => void;
  /** 一時停止 (再生中のみ呼ばれる想定)。 */
  pause: () => void;
  /** 次の曲へ。 */
  next: () => void;
  /** 前の曲へ (キューの先頭では今の曲を最初から、はエンジン側の仕様)。 */
  prev: () => void;
  /** 絶対位置 (秒) へシーク。 */
  seekTo: (seconds: number) => void;
  /** 相対シーク (秒。正で進む、負で戻る)。 */
  seekBy: (seconds: number) => void;
}

/** seekbackward / seekforward で OS がオフセットを渡してこないときの既定値 (秒)。 */
const SEEK_STEP_SEC = 10;

function mediaSessionSupported(): boolean {
  try {
    return (
      typeof navigator !== "undefined" &&
      "mediaSession" in navigator &&
      !!navigator.mediaSession
    );
  } catch {
    return false;
  }
}

/** 相対パス ("/illit-audio/magnetic.jpg" など) を絶対 URL にする。
 * MediaMetadata の artwork は OS 側が読みに行くため、絶対 URL の方が確実。 */
function toAbsoluteUrl(src: string): string {
  if (/^https?:\/\//i.test(src)) return src;
  try {
    return new URL(src, window.location.href).href;
  } catch {
    return src;
  }
}

/**
 * Media Session をミニプレイヤーに接続する。
 * - track が変わるたびに曲名・アーティスト・アルバム・ジャケットを OS へ渡す。
 * - playing が変わるたびに playbackState を更新する。
 * - 再生位置が進むたびに setPositionState で OS のシークバーを更新する。
 * - マウント時にアクションハンドラを一度だけ登録する
 *   (コールバックは ref 経由で呼ぶため、再レンダーのたびに登録し直さない)。
 */
export function useMusicMediaSession(
  track: MusicMediaSessionTrack | null,
  playing: boolean,
  positionSec: number,
  durationSec: number,
  controls: MusicMediaSessionControls,
): void {
  const controlsRef = useRef(controls);
  controlsRef.current = controls;

  // メタデータ + 再生状態 (曲が変わったとき・再生 / 停止が変わったとき)。
  useEffect(() => {
    if (!mediaSessionSupported()) return;
    const ms = navigator.mediaSession;
    if (!track) {
      try {
        ms.metadata = null;
      } catch {
        /* なくても動く */
      }
      try {
        ms.playbackState = "none";
      } catch {
        /* なくても動く */
      }
      return;
    }
    try {
      ms.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: track.artworkSrc
          ? [{ src: toAbsoluteUrl(track.artworkSrc) }]
          : [],
      });
    } catch {
      /* メタデータを渡せなくても再生は続ける */
    }
    try {
      ms.playbackState = playing ? "playing" : "paused";
    } catch {
      /* なくても動く */
    }
  }, [track, playing]);

  // 再生位置 (OS のシークバー用)。進捗イベント (約 4Hz) で更新される。
  useEffect(() => {
    if (!mediaSessionSupported() || !track) return;
    if (!Number.isFinite(durationSec) || durationSec <= 0) return;
    if (!Number.isFinite(positionSec)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: durationSec,
        playbackRate: 1,
        position: Math.min(Math.max(0, positionSec), durationSec),
      });
    } catch {
      /* setPositionState 未対応 (一部の Safari) でも再生は続ける */
    }
  }, [track, positionSec, durationSec]);

  // アクションハンドラ (マウント時に一度だけ登録し、アンマウント時に外す)。
  useEffect(() => {
    if (!mediaSessionSupported()) return;
    const ms = navigator.mediaSession;
    const setHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ): void => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        /* 未対応のアクションがあっても他は登録する */
      }
    };
    setHandler("play", () => controlsRef.current.play());
    setHandler("pause", () => controlsRef.current.pause());
    setHandler("previoustrack", () => controlsRef.current.prev());
    setHandler("nexttrack", () => controlsRef.current.next());
    setHandler("seekto", (details) => {
      if (details.seekTime != null && Number.isFinite(details.seekTime)) {
        controlsRef.current.seekTo(details.seekTime);
      }
    });
    setHandler("seekbackward", (details) => {
      controlsRef.current.seekBy(-(details.seekOffset ?? SEEK_STEP_SEC));
    });
    setHandler("seekforward", (details) => {
      controlsRef.current.seekBy(details.seekOffset ?? SEEK_STEP_SEC);
    });
    return () => {
      setHandler("play", null);
      setHandler("pause", null);
      setHandler("previoustrack", null);
      setHandler("nexttrack", null);
      setHandler("seekto", null);
      setHandler("seekbackward", null);
      setHandler("seekforward", null);
    };
  }, []);
}
