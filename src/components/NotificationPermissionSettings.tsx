// 設定画面・通知タブの OS 通知 + Web Push 設定 (2026-12-12 日次 #1・#4 通知班)。
// #4: OS 通知の許可状態 (許可/未設定/拒否) を表示し、未設定のときだけ
// 再要求ボタンを出す。拒否の場合はブラウザ設定への案内を出す。
// #1: Web Push (ブラウザ/タブを閉じていても届く通知) の有効化/無効化。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getPushStatus,
  enablePushNotifications,
  disablePushNotifications,
  isPushSupported,
  type PushStatus,
} from "@/lib/pushClient";

type OsPermission = "granted" | "denied" | "default" | "unsupported";

function osPermissionLabel(p: OsPermission): string {
  switch (p) {
    case "granted":
      return "許可済み";
    case "denied":
      return "拒否されています";
    case "default":
      return "未設定";
    default:
      return "このブラウザでは利用できません";
  }
}

function pushStatusLabel(s: PushStatus): string {
  switch (s) {
    case "on":
      return "有効 (この端末に届きます)";
    case "off":
      return "無効";
    // 2026-12-12 連続スイープ 1541 #1: 購読が別アカウントに紐付いたまま。
    case "stale":
      return "無効 (別アカウントの登録が残っています。再登録してください)";
    case "denied":
      return "通知が拒否されています";
    case "not-configured":
      return "サーバー側で未設定のため利用できません";
    // 2026-12-15 連続スイープ 0741 #12: 取得失敗は未設定と区別し再試行可能に。
    case "error":
      return "状態を取得できませんでした";
    default:
      return "このブラウザでは利用できません";
  }
}

export default function NotificationPermissionSettings() {
  const [osPermission, setOsPermission] = useState<OsPermission>("default");
  const [pushStatus, setPushStatus] = useState<PushStatus>("off");
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState("");
  const [osBusy, setOsBusy] = useState(false);

  // 2026-12-13 連続スイープ 1541 #45: refresh の連番。古い応答が
  // 有効化／無効化の結果を上書きしないよう、最新だけ適用する。
  const refreshSeqRef = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    if (typeof window === "undefined" || !("Notification" in window)) {
      setOsPermission("unsupported");
    } else {
      setOsPermission(Notification.permission as OsPermission);
    }
    if (isPushSupported()) {
      try {
        const s = await getPushStatus();
        if (seq !== refreshSeqRef.current) return;
        setPushStatus(s.status);
      } catch {
        // 状態取得の失敗は表示を変えない。
      }
    } else {
      setPushStatus("unsupported");
    }
  }, []);

  useEffect(() => {
    refresh();
    // 2026-12-12 日次 #4 (通知班): permission はブラウザ設定で変わる
    // (イベントが無い) ため、タブ表示時・フォーカス時に再読込する。
    // そうしないとブラウザ設定で許可し直しても表示が「拒否」のままになる。
    const onFocus = () => refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const requestOsPermission = async () => {
    if (!("Notification" in window)) return;
    setOsBusy(true);
    try {
      const perm = await Notification.requestPermission();
      setOsPermission(perm as OsPermission);
    } catch {
      // 要求の失敗は状態を変えない。
    } finally {
      setOsBusy(false);
    }
  };

  const enablePush = async () => {
    refreshSeqRef.current++;
    setPushBusy(true);
    setPushMsg("");
    const r = await enablePushNotifications();
    if (r.ok) {
      setPushMsg("プッシュ通知を有効にしました");
      setOsPermission(typeof window !== "undefined" && "Notification" in window ? (Notification.permission as OsPermission) : "default");
    } else {
      setPushMsg(r.error || "有効化に失敗しました");
    }
    await refresh();
    setPushBusy(false);
  };

  const disablePush = async () => {
    refreshSeqRef.current++;
    setPushBusy(true);
    setPushMsg("");
    const r = await disablePushNotifications();
    if (r.ok) setPushMsg("プッシュ通知を無効にしました");
    else setPushMsg(r.error || "無効化に失敗しました");
    await refresh();
    setPushBusy(false);
  };

  return (
    <>
      <div className="card space-y-1">
        <div className="font-bold">OS通知</div>
        <div className="text-sm text-muted">
          タブを開いている間に画面の外へ出す通知です。状態：{osPermissionLabel(osPermission)}
        </div>
        {osPermission === "default" && (
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={requestOsPermission} disabled={osBusy}>
            {osBusy ? "要求しています…" : "OS通知を許可する"}
          </button>
        )}
        {osPermission === "denied" && (
          <div className="text-sm text-muted">
            ブラウザで通知が拒否されています。ブラウザのサイト設定（アドレスバーの鍵アイコンなど）から通知を許可してください。
          </div>
        )}
        {osPermission === "granted" && (
          <div className="text-sm text-muted">OS通知は許可されています。</div>
        )}
      </div>
      <div className="card space-y-1">
        <div className="font-bold">プッシュ通知（ブラウザを閉じていても届く）</div>
        <div className="text-sm text-muted">
          状態：{pushStatusLabel(pushStatus)}
          {pushStatus === "off" && "。有効にすると、ブラウザやタブを閉じている間も DM・メンションなどの通知が届きます。"}
        </div>
        {(pushStatus === "off" || pushStatus === "stale" || pushStatus === "error") && (
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={enablePush} disabled={pushBusy}>
            {pushBusy ? "有効にしています…" : pushStatus === "stale" ? "このアカウントで再登録する" : "プッシュ通知を有効にする"}
          </button>
        )}
        {pushStatus === "error" && (
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => refresh()} disabled={pushBusy}>
            状態を再取得する
          </button>
        )}
        {(pushStatus === "on" || pushStatus === "stale") && (
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={disablePush} disabled={pushBusy}>
            {pushBusy ? "無効にしています…" : "プッシュ通知を無効にする"}
          </button>
        )}
        {pushStatus === "denied" && (
          <div className="text-sm text-muted">
            ブラウザで通知が拒否されています。ブラウザのサイト設定から通知を許可してから有効にしてください。
          </div>
        )}
        {pushMsg && <div className="text-sm text-muted">{pushMsg}</div>}
      </div>
    </>
  );
}
