"use client";
import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import { getSocket } from "@/lib/socket";
import CallModal from "./CallModal";
import {
  BANNER_EVENTS,
  clearIncomingCall,
  emitIncomingCall,
  type IncomingCallInfo,
} from "@/lib/bannerBus";
import { startRingtone, stopRingtone } from "@/lib/ringtone";

// アプリ全体で発着信を検知するグローバルマネージャ。layout に1つだけ配置する。
// 着信表示は全画面共通の上部バナー（TopBannerCenter）にした。
// 以前は CallModal の全画面オーバーレイだったが、ファイター/クリッカーの
// フルスクリーン中はブラウザがフルスクリーン要素の外側を表示しないため、
// 着信モーダルが一切見えなかった（ユーザー報告の主因）。
// バナーは (main) レイアウト + 各ゲームのフルスクリーン用ラッパー内に配置し、
// どちらか一方だけが描画される。着信音もここで鳴らす。
export default function GlobalCallManager() {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  // ゲーム中は DM 通話も全画面モーダルではなくフローティング窓で表示する
  // （全画面モーダルだとゲームが一切見えなくなるため）。
  const pathname = usePathname();
  const inGames = pathname?.startsWith("/games") ?? false;
  const [incoming, setIncoming] = useState<IncomingCallInfo | null>(null);
  const [activeCall, setActiveCall] = useState<{ callId: string; partnerUserId: string; partnerName: string; video: boolean; autoStart: boolean } | null>(null);
  // onIncoming は meId 依存の effect 内で登録されるため、state を直接見ると
  // マウント時の古い値を掴む。最新の通話状態は ref 経由で見る。
  const incomingRef = useRef(incoming);
  const activeCallRef = useRef(activeCall);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);
  useEffect(() => { activeCallRef.current = activeCall; }, [activeCall]);
  // busy 自動拒否の PATCH は1通話につき1回だけ（発信側が5秒おきに再送してくるため）
  const busyDeclinedRef = useRef<Set<string>>(new Set());

  const clearIncoming = (callId?: string) => {
    // callId が指定され、今の着信と違う場合は何もしない（古い通話の
    // キャンセルが新しい着信のバナー・着信音を消さないようにする）
    const current = incomingRef.current;
    if (callId && current?.callId && current.callId !== callId) return;
    setIncoming(null);
    clearIncomingCall(callId);
    stopRingtone();
  };

  useEffect(() => {
    if (!meId) return;
    const s = getSocket();
    // join:user は RealtimeConnector が担当する(ここで重複して送ると、在席情報の設定を巻き込む恐れがあった)

    const onIncoming = (data: any) => {
      const current = activeCallRef.current || incomingRef.current;
      if (current) {
        // 同じ通話の再送は無視する(発信側は5秒おきに call:invite を再送する)。
        // ここで decline すると、表示中の着信が自分の再送で消えてしまう。
        if (current.callId === data?.callId) return;
        // 通話中・着信表示中は「話し中」: 発信側へ call:decline を即返し、
        // 後続の着信は受け取らない。call:declined を受けた発信側は
        // activeCall を消し、再送ループも止まる。
        if (data?.from) s.emit("call:decline", { to: data.from, callId: data.callId });
        // C-P1-1: 以前は decline を返すだけで DMCallLog が ringing のまま残り、
        // DM に「不在着信」でも「拒否」でもない宙ぶらりんの記録が残っていた。
        // 話し中拒否もログへ declined として残す（1通話1回）。
        if (data?.callId && data?.from && !busyDeclinedRef.current.has(data.callId)) {
          busyDeclinedRef.current.add(data.callId);
          fetch(`/api/dm/${data.from}/call`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ callId: data.callId, action: "end", status: "declined" }),
          }).catch(() => {});
        }
        return;
      }
      const info: IncomingCallInfo = { callId: data?.callId, from: data?.from, fromName: data?.fromName, video: !!data?.video };
      setIncoming(info);
      emitIncomingCall(info);
      startRingtone(info.callId);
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
      clearIncoming(callId);
      setActiveCall((current) => (callId && current?.callId && current.callId !== callId ? current : null));
    };
    const onDeclined = ({ callId }: any = {}) => {
      const current = activeCallRef.current;
      setActiveCall((cur) => (callId && cur?.callId && cur.callId !== callId ? cur : null));
      // C-P1-1 残り: 発信側も declined を PATCH する。相手側の PATCH
      // （話し中拒否・通常拒否）がネットワーク不良等で届かなかった場合でも、
      // DMCallLog が ringing のまま残らないようにする。相手側が既に
      // declined へ PATCH 済みなら同じ値の書き戻しになるだけなので冪等。
      // （話し中拒否の PATCH 自体は onIncoming 側に実装済み。
      //  陳腐化した ringing ログのサーバー側定期掃除は server.js 側の
      //  対応が必要なため、ここでは行わない。）
      if (callId && current && current.callId === callId && !busyDeclinedRef.current.has(callId)) {
        busyDeclinedRef.current.add(callId);
        fetch(`/api/dm/${current.partnerUserId}/call`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId, action: "end", status: "declined" }),
        }).catch(() => {});
      }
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

  // dm:call-log (start) を着信のフォールバック経路にする。call:incoming は
  // 一度きりのソケットイベントで、相手の瞬断・レート制限・読み込み中に
  // 取りこぼすと着信が一生出ない。POST 時にサーバーが両者へ送る
  // dm:call-log (phase=start) は別経路のため、こちらが届けばバナーを出す。
  // 同じ callId の着信が既に表示中なら何もしない (二重バナー防止)。
  // RealtimeConnector が app:dm-call-log へ中継する。
  useEffect(() => {
    if (!meId) return;
    const onCallLog = (e: Event) => {
      const d: any = (e as CustomEvent).detail;
      if (!d || d.toId !== meId || d.fromId === meId || !d.callId) return;
      if (d.phase === "start" && d.status === "ringing") {
        const current = activeCallRef.current || incomingRef.current;
        if (current?.callId === d.callId) return;
        if (current) {
          // 通話中・着信表示中は call:incoming と同じく話し中拒否。
          if (d.fromId) getSocket().emit("call:decline", { to: d.fromId, callId: d.callId });
          if (!busyDeclinedRef.current.has(d.callId)) {
            busyDeclinedRef.current.add(d.callId);
            fetch(`/api/dm/${d.fromId}/call`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ callId: d.callId, action: "end", status: "declined" }),
            }).catch(() => {});
          }
          return;
        }
        const info: IncomingCallInfo = { callId: d.callId, from: d.fromId, fromName: d.fromName || "通話", video: !!d.video };
        setIncoming(info);
        emitIncomingCall(info);
        startRingtone(info.callId);
      } else if ((d.phase === "answer" || d.phase === "end") && incomingRef.current?.callId === d.callId) {
        // 別タブ・別端末で応答/終了された着信バナーを消す。
        clearIncoming(d.callId);
      }
    };
    window.addEventListener("app:dm-call-log", onCallLog);
    return () => window.removeEventListener("app:dm-call-log", onCallLog);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meId]);

  // #8: DM通話の開始・終了を VoiceCallContext (サイドバーの VoiceUserPanel)
  // へ知らせる。サイドバーのミュート／スピーカーミュートはボイスチャンネル用
  // のため、DM通話中は無効化して DM通話のマイクが止まらないようにする。
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("app:dm-call-state", { detail: { active: !!activeCall } }));
  }, [activeCall]);

  // 発信側から呼ばれるグローバルイベント(DMページから起動)
  useEffect(() => {
    const handler = (e: any) => setActiveCall({ ...e.detail, autoStart: true });
    window.addEventListener("app:start-call", handler);
    return () => window.removeEventListener("app:start-call", handler);
  }, []);

  // バナー（フルスクリーン内のホスト含む）からの応答・拒否要求
  useEffect(() => {
    const onAcceptReq = (e: Event) => {
      const callId = (e as CustomEvent<{ callId?: string }>).detail?.callId;
      if (!callId || incomingRef.current?.callId !== callId) return;
      void acceptCall();
    };
    const onDeclineReq = (e: Event) => {
      const callId = (e as CustomEvent<{ callId?: string }>).detail?.callId;
      if (!callId || incomingRef.current?.callId !== callId) return;
      void declineCall();
    };
    window.addEventListener(BANNER_EVENTS.callAcceptRequest, onAcceptReq);
    window.addEventListener(BANNER_EVENTS.callDeclineRequest, onDeclineReq);
    return () => {
      window.removeEventListener(BANNER_EVENTS.callAcceptRequest, onAcceptReq);
      window.removeEventListener(BANNER_EVENTS.callDeclineRequest, onDeclineReq);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 着信表示の取りこぼし対策: 発信側がタブを閉じるなどして call:cancel が
  // 届かなかった場合でも、着信画面が残り続けないよう70秒で消す
  // （発信側の呼び出し上限は60秒のため、通常はそれより先に消える）。
  useEffect(() => {
    if (!incoming) return;
    const id = incoming.callId;
    const t = window.setTimeout(() => {
      clearIncoming(id);
    }, 70_000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  const acceptCall = async () => {
    const target = incomingRef.current;
    if (!target) return;
    // フルスクリーン中に応答した場合、通話画面（CallModal）はフルスクリーン要素の
    // 外側にあるため見えない。先にフルスクリーンを抜けてから通話を開始する。
    try {
      if (typeof document !== "undefined" && document.fullscreenElement) await document.exitFullscreen();
    } catch {}
    try {
      await fetch(`/api/dm/${target.from}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: target.callId, action: "answer" }),
      });
    } catch {}
    setActiveCall({ callId: target.callId, partnerUserId: target.from, partnerName: target.fromName, video: target.video, autoStart: true });
    clearIncoming(target.callId);
  };
  const declineCall = async () => {
    const target = incomingRef.current;
    if (!target) return;
    getSocket().emit("call:decline", { to: target.from, callId: target.callId });
    try {
      await fetch(`/api/dm/${target.from}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: target.callId, action: "end", status: "declined" }),
      });
    } catch {}
    clearIncoming(target.callId);
  };

  return (
    <>
      {activeCall && (
        <CallModal
          callId={activeCall.callId}
          myUserId={meId}
          partnerUserId={activeCall.partnerUserId}
          partnerName={activeCall.partnerName}
          video={activeCall.video}
          autoStart={activeCall.autoStart}
          floating={inGames}
          onEnd={() => setActiveCall(null)}
        />
      )}
    </>
  );
}

// DMページなどから通話開始をリクエストするヘルパー
// existingCallId が渡された場合はそれを使う(呼び出し元が既に /api/dm/[userId]/call への POST で
// DMCallLog を作成済みのケース)。ここで無条件にもう一度 POST してしまうと、1回の発信につき
// DMCallLog が2件作成されてしまい、DM画面に「不在着信」が二重に表示される原因になっていた。
export async function startOutgoingCall(toUserId: string, toName: string, video: boolean, myUserId: string, myName: string, existingCallId?: string) {
  let callId = existingCallId || "";
  if (!callId) {
    // サーバー側で DMCallLog を事前作成し、その id を callId として使う。
    // これにより「不在着信」「通話時間」の集計が DM ページで確実に行えるようになる。
    try {
      const res = await fetch(`/api/dm/${toUserId}/call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ video }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.callId) callId = data.callId;
    } catch {}
  }
  if (!callId) callId = [myUserId, toUserId].sort().join("-") + "-" + Date.now();
  getSocket().emit("call:invite", { to: toUserId, callId, video });
  window.dispatchEvent(new CustomEvent("app:start-call", { detail: { callId, partnerUserId: toUserId, partnerName: toName, video } }));
  return callId;
}
