"use client";
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { getSocket } from "@/lib/socket";
import CallModal from "./CallModal";

// アプリ全体で発着信を検知して CallModal を表示するグローバルマネージャ
// layout に1つだけ配置する
export default function GlobalCallManager() {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const [incoming, setIncoming] = useState<{ from: string; fromName: string; callId: string; video: boolean } | null>(null);
  const [activeCall, setActiveCall] = useState<{ callId: string; partnerName: string; video: boolean; autoStart: boolean } | null>(null);

  useEffect(() => {
    if (!meId) return;
    const s = getSocket();
    s.emit("join:user", { userId: meId });

    const onIncoming = (data: any) => {
      setIncoming(data);
      if (typeof window !== "undefined") {
        if ("Notification" in window && document.hidden && Notification.permission === "granted") {
          new Notification(`${data?.fromName || "だれか"} から着信`, {
            body: data?.video ? "ビデオ通話の着信です" : "音声通話の着信です",
            tag: `call-${data?.callId || "incoming"}`,
          });
        }
        navigator.vibrate?.([180, 120, 180, 120, 260]);
      }
    };
    const onCancelled = ({ callId }: any = {}) => {
      setIncoming((current) => (callId && current?.callId && current.callId !== callId ? current : null));
      setActiveCall((current) => (callId && current?.callId && current.callId !== callId ? current : null));
    };
    const onDeclined = ({ callId }: any = {}) => {
      setActiveCall((current) => (callId && current?.callId && current.callId !== callId ? current : null));
    };

    s.on("call:incoming", onIncoming);
    s.on("call:cancelled", onCancelled);
    s.on("call:declined", onDeclined);
    return () => {
      s.off("call:incoming", onIncoming);
      s.off("call:cancelled", onCancelled);
      s.off("call:declined", onDeclined);
    };
  }, [meId]);

  // 発信側から呼ばれるグローバルイベント(DMページから起動)
  useEffect(() => {
    const handler = (e: any) => setActiveCall({ ...e.detail, autoStart: true });
    window.addEventListener("app:start-call", handler);
    return () => window.removeEventListener("app:start-call", handler);
  }, []);

  const acceptCall = () => {
    if (!incoming) return;
    setActiveCall({ callId: incoming.callId, partnerName: incoming.fromName, video: incoming.video, autoStart: true });
    setIncoming(null);
  };
  const declineCall = () => {
    if (!incoming) return;
    getSocket().emit("call:decline", { to: incoming.from, callId: incoming.callId });
    setIncoming(null);
  };

  return (
    <>
      {incoming && !activeCall && (
        <CallModal
          callId={incoming.callId}
          myUserId={meId}
          partnerName={incoming.fromName}
          video={incoming.video}
          isIncoming
          onAccept={acceptCall}
          onDecline={declineCall}
          onEnd={() => setIncoming(null)}
        />
      )}
      {activeCall && (
        <CallModal
          callId={activeCall.callId}
          myUserId={meId}
          partnerName={activeCall.partnerName}
          video={activeCall.video}
          autoStart={activeCall.autoStart}
          onEnd={() => setActiveCall(null)}
        />
      )}
    </>
  );
}

// DMページなどから通話開始をリクエストするヘルパー
export async function startOutgoingCall(toUserId: string, toName: string, video: boolean, myUserId: string, myName: string) {
  // サーバー側で DMCallLog を事前作成し、その id を callId として使う。
  // これにより「不在着信」「通話時間」の集計が DM ページで確実に行えるようになる。
  let callId = "";
  try {
    const res = await fetch(`/api/dm/${toUserId}/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video }),
    });
    const data = await res.json().catch(() => ({}));
    if (data?.callId) callId = data.callId;
  } catch {}
  if (!callId) callId = [myUserId, toUserId].sort().join("-") + "-" + Date.now();
  getSocket().emit("call:invite", { to: toUserId, from: myUserId, fromName: myName, callId, video });
  window.dispatchEvent(new CustomEvent("app:start-call", { detail: { callId, partnerName: toName, video } }));
  return callId;
}
