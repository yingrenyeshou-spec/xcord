"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import { getSocket } from "@/lib/socket";
import dynamic from "next/dynamic";

// PERF-1207-A: CallModal (useWebRTCCall・通話画面全体) は通話が始まるまで
// 読まない。従来は静的 import のため (main) レイアウトの共有チャンクに入り、
// 通話を使わないページの初期 JS を押し上げていた。activeCall があるときだけ
// 描画されるので、遅延読み込みで十分 (応答時のチャンク取得は通話確立より速い)。
const CallModal = dynamic(() => import("./CallModal"), { ssr: false });
import {
  BANNER_EVENTS,
  clearIncomingCall,
  emitIncomingCall,
  type IncomingCallInfo,
} from "@/lib/bannerBus";
import { startRingtone, stopRingtone } from "@/lib/ringtone";
import { closeOsNotification, showOsNotification } from "@/lib/osNotify";
import { isDnd } from "@/lib/dndState";

// アプリ全体で発着信を検知するグローバルマネージャ。layout に1つだけ配置する。
// 着信表示は全画面共通の上部バナー（TopBannerCenter）にした。
// 以前は CallModal の全画面オーバーレイだったが、ファイター/クリッカーの
// フルスクリーン中はブラウザがフルスクリーン要素の外側を表示しないため、
// 着信モーダルが一切見えなかった（ユーザー報告の主因）。
// バナーは (main) レイアウト + 各ゲームのフルスクリーン用ラッパー内に配置し、
// どちらか一方だけが描画される。着信音もここで鳴らす。
// 2026-11-22 05:41 #12: 通話中の二重発信ガード用。GlobalCallManager が
// activeCall の変化をここへ写し、startOutgoingCall が発信前に読む。
// (DMページの call() は DMCallLog の POST を先に行うため、そちらも
// isCallActive() で事前に弾く。POST だけ先行すると呼び出しログだけ残る。)
let activeCallIdForGuard: string | null = null;
// 2026-11-24 calls-persist A: フルスクリーン内の FullscreenCallBar が
// DM通話中であること・相手名を読むためのモジュール変数（id と対で同期）。
let activeCallNameForGuard: string | null = null;

// 2026-12-09 日次 #17: DM通話のミュート状態・通話時間（CallModal が持つ値を
// フルスクリーン内バーへ届けるためのモジュール変数。activeCallIdForGuard と同じ流儀）。
let activeCallAudioEnabledForGuard: boolean = true;
let activeCallElapsedForGuard: number = 0;
// 2026-12-11 連続スイープ 2141 通話 #11: DM通話のデフン状態もモジュール変数へ
// 同期する（CallModal のローカル state だけではフルスクリーン内バーに届かない）。
let activeCallDeafenedForGuard: boolean = false;

/** 現在 DM通話中かどうか (発信ガード用)。 */
export function isCallActive(): boolean {
  return !!activeCallIdForGuard;
}

/** 現在の DM通話の情報（フルスクリーン内バー用）。state を持たないため
 * マウント時に取りこぼした着信・通話も読める。 */
export function getDmCallInfo(): { active: boolean; partnerName?: string; callId?: string; audioEnabled?: boolean; elapsed?: number; deafened?: boolean } {
  if (!activeCallIdForGuard) return { active: false };
  return { active: true, partnerName: activeCallNameForGuard ?? undefined, callId: activeCallIdForGuard, audioEnabled: activeCallAudioEnabledForGuard, elapsed: activeCallElapsedForGuard, deafened: activeCallDeafenedForGuard };
}

/** DM通話のミュート状態・通話時間を設定し、app:dm-call-state を送り直す
 * （CallModal 用。toggleAudio 時など audioEnabled／elapsed が変わるたびに呼ぶ）。 */
export function setDmCallAudioState(audioEnabled: boolean, elapsed: number) {
  activeCallAudioEnabledForGuard = audioEnabled;
  activeCallElapsedForGuard = elapsed;
  if (!activeCallIdForGuard) return;
  window.dispatchEvent(new CustomEvent("app:dm-call-state", {
    detail: { active: true, partnerName: activeCallNameForGuard ?? undefined, callId: activeCallIdForGuard, audioEnabled, elapsed, deafened: activeCallDeafenedForGuard },
  }));
}

/** DM通話のデフン状態を設定し、app:dm-call-state を送り直す
 * （CallModal 用。setDmCallAudioState と対で使う）。 */
export function setDmCallDeafenedState(deafened: boolean) {
  activeCallDeafenedForGuard = deafened;
  if (!activeCallIdForGuard) return;
  window.dispatchEvent(new CustomEvent("app:dm-call-state", {
    detail: { active: true, partnerName: activeCallNameForGuard ?? undefined, callId: activeCallIdForGuard, audioEnabled: activeCallAudioEnabledForGuard, elapsed: activeCallElapsedForGuard, deafened },
  }));
}

export default function GlobalCallManager() {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  // ゲーム中は DM 通話も全画面モーダルではなくフローティング窓で表示する
  // （全画面モーダルだとゲームが一切見えなくなるため）。
  const pathname = usePathname();
  const inGames = pathname?.startsWith("/games") ?? false;
  const [incoming, setIncoming] = useState<IncomingCallInfo | null>(null);
  const [activeCall, setActiveCall] = useState<{ callId: string; partnerUserId: string; partnerName: string; video: boolean; autoStart: boolean; isCaller: boolean } | null>(null);
  // 2026-12-07 blitz I班 #3: DM通話の最小化状態。最小化中は CallModal を
  // floating（ドラッグできる窓）で表示し、通話は継続する。全画面に戻す
  // ボタンで復帰する。通話が終わる・変わるとリセットする。
  const [dmMinimized, setDmMinimized] = useState(false);
  useEffect(() => {
    if (!activeCall) setDmMinimized(false);
  }, [activeCall]);
  // onIncoming は meId 依存の effect 内で登録されるため、state を直接見ると
  // マウント時の古い値を掴む。最新の通話状態は ref 経由で見る。
  const incomingRef = useRef(incoming);
  const activeCallRef = useRef(activeCall);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);
  useEffect(() => { activeCallRef.current = activeCall; }, [activeCall]);
  // busy 自動拒否の PATCH は1通話につき1回だけ（発信側が5秒おきに再送してくるため）
  const busyDeclinedRef = useRef<Set<string>>(new Set());
  // 2026-12-12 連続スイープ 2141 通話 #4: 応答／拒否の実行中ガード。
  // acceptCall は answer PATCH のリトライで最大数秒かかるため、その間の
  // 二重応答・応答後の拒否・拒否後の応答をここで一元管理する。
  // 拒否だけは応答実行中でも割り込める (拒否が勝つ。下記 declineCall)。
  const respondingRef = useRef<{ callId: string; action: "accept" | "decline" } | null>(null);
  // 2026-11-22 05:41 #17: busyDeclinedRef が無制限に増えないよう、追加から
  // 90秒後にエントリを消す (発信側の再送は5秒間隔・呼び出し上限60秒のため、
  // 90秒あれば重複 PATCH 防止の役目は果たす)。サイズ上限 1000 件も付け、
  // 万一タイマーが残ってもタブの寿命で肥大化しないようにする。
  const markBusyDeclined = useCallback((callId: string) => {
    const set = busyDeclinedRef.current;
    if (set.has(callId)) return false;
    if (set.size >= 1000) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
    set.add(callId);
    window.setTimeout(() => { set.delete(callId); }, 90_000);
    return true;
  }, []);

  const clearIncoming = (callId?: string) => {
    // callId が指定され、今の着信と違う場合は何もしない（古い通話の
    // キャンセルが新しい着信のバナー・着信音を消さないようにする）
    const current = incomingRef.current;
    if (callId && current?.callId && current.callId !== callId) return;
    // 2026-11-24 calls-persist N-3: 着信バナーと一緒に OS ネイティブ通知も閉じる。
    if (current?.callId) closeOsNotification(`call-${current.callId}`);
    if (callId) closeOsNotification(`call-${callId}`);
    // 2026-12-12 連続スイープ 2141 通話 #4: ref も同期的に落とす。
    // state→ref の effect 同期だけだと、キャンセル直後に完了した
    // acceptCall の再確認が古い着信を見て通話を復活させてしまう。
    incomingRef.current = null;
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
        if (data?.callId && data?.from && markBusyDeclined(data.callId)) {
          fetch(`/api/dm/${data.from}/call`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ callId: data.callId, action: "end", status: "declined" }),
          }).catch(() => {});
        }
        return;
      }
      // 2026-11-29 連続スイープ 1541 #39: 「取り込み中」(DND) の間は着信音・
      // バイブ・OS通知を出さず、着信モーダルも出さない。話し中拒否と同じ扱い
      // (即 decline＋拒否ログ) にし、発信側の呼び出しループを止める。
      // DND は通知の抑止であり通話不能ではないが、RealtimeConnector が
      // DND 中のバナー／OS通知／音をすべて抑止するのと整合させ、着信を
      // 黙って見逃すのではなく拒否として DM 一覧に残す。無音のまま放置
      // すると発信側が 60 秒リングし続けるため、放置はしない。
      if (isDnd()) {
        if (data?.from) s.emit("call:decline", { to: data.from, callId: data.callId });
        if (data?.callId && data?.from && markBusyDeclined(data.callId)) {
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
        // 2026-11-24 calls-persist N-3: OS 通知は osNotify 経由で参照を保持し、
        // clearIncoming で close() できるようにする。
        if ("Notification" in window && document.hidden && Notification.permission === "granted") {
          showOsNotification(
            `${data?.fromName || "だれか"} から着信`,
            data?.video ? "ビデオ通話の着信です" : "音声通話の着信です",
            `call-${data?.callId || "incoming"}`,
          );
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
      if (callId && current && current.callId === callId && markBusyDeclined(callId)) {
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
    // 2026-11-24 calls-persist C-1: サーバーが call:cancel / call:decline
    // を検証で捨てた時のフィードバック。捨てられた場合、相手の着信バナーは
    // 70秒バックストップまで残る。PATCH end で DMCallLog を終わらせると
    // サーバーが両者へ dm:call-log (phase=end) を送り、相手側の
    // GlobalCallManager が着信バナーを消す（ログが無い場合は PATCH が
    // 404 になり、その時はトーストで発信者へ知らせる）。
    const onCancelFailed = ({ callId, to }: any = {}) => {
      if (!callId || !to) return;
      fetch(`/api/dm/${to}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId, action: "end", status: "cancelled" }),
      }).then((r) => {
        if (!r.ok) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の終了を相手に伝えられませんでした（相手側はまもなく自動で消えます）", kind: "discord" } }));
        }
      }).catch(() => {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の終了を相手に伝えられませんでした（相手側はまもなく自動で消えます）", kind: "discord" } }));
      });
    };
    // 2026-12-04 1341 #6: onCancelFailed と同じく、PATCH が失敗したら
    // トーストで知らせる。従来は無言で、拒否が届かなかったことに受信者が
    // 気づけず、発信側は 70秒バックストップまで呼び出しが鳴り続けた。
    const onDeclineFailed = ({ callId, to }: any = {}) => {
      if (!callId || !to) return;
      const notifyFailed = () => {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "拒否を相手に伝えられませんでした（相手側はまもなく自動で消えます）", kind: "discord" } }));
      };
      fetch(`/api/dm/${to}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId, action: "end", status: "declined" }),
      }).then((r) => {
        if (!r.ok) notifyFailed();
      }).catch(() => {
        notifyFailed();
      });
    };
    s.on("call:cancel-failed", onCancelFailed);
    s.on("call:decline-failed", onDeclineFailed);
    return () => {
      s.off("call:incoming", onIncoming);
      s.off("call:cancelled", onCancelled);
      s.off("call:declined", onDeclined);
      s.off("call:cancel-failed", onCancelFailed);
      s.off("call:decline-failed", onDeclineFailed);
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
          if (markBusyDeclined(d.callId)) {
            fetch(`/api/dm/${d.fromId}/call`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ callId: d.callId, action: "end", status: "declined" }),
            }).catch(() => {});
          }
          return;
        }
        // 2026-11-29 連続スイープ 1541 #39: フォールバック経路 (dm:call-log)
        // でも DND 中は onIncoming と同じく即 decline し、着信音・バイブ・
        // OS通知・着信モーダルを出さない。ここだけ通すと DND が抜け道になる。
        if (isDnd()) {
          if (d.fromId) getSocket().emit("call:decline", { to: d.fromId, callId: d.callId });
          if (markBusyDeclined(d.callId)) {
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
    // 2026-11-24 calls-persist A: フルスクリーン内バーへ相手名・callId も送る。
    // 2026-12-09 日次 #17: ミュート状態・通話時間も載せる（ボイス欄と同型）。
    // 2026-12-11 連続スイープ 2141 通話 #11: 通話が終わったらデフン状態も
    // 初期値へ戻す（次回通話のバーに前回のデフンが残らないように）。
    if (!activeCall) activeCallDeafenedForGuard = false;
    window.dispatchEvent(new CustomEvent("app:dm-call-state", { detail: { active: !!activeCall, partnerName: activeCall?.partnerName, callId: activeCall?.callId, audioEnabled: activeCallAudioEnabledForGuard, elapsed: activeCallElapsedForGuard, deafened: activeCallDeafenedForGuard } }));
    // 2026-11-22 05:41 #12: 二重発信ガード用のモジュール変数も同期する。
    activeCallIdForGuard = activeCall?.callId ?? null;
    activeCallNameForGuard = activeCall?.partnerName ?? null;
  }, [activeCall]);

  // 発信側から呼ばれるグローバルイベント(DMページから起動)
  useEffect(() => {
    const handler = (e: any) => {
      // 2026-11-22 05:41 #12: 通話中に別の相手への発信が来たら無視する。
      // 従来は activeCall が差し替わり、key の無い同じ CallModal インスタンスが
      // 再利用されて started.current が true のまま startCall がスキップされ、
      // 古い通話が新しい相手の名前で動き続けた。startOutgoingCall 側でも
      // 同じガードがあるが、直接 app:start-call を送る経路もここで弾く。
      const next = e.detail;
      if (activeCallRef.current && next?.callId && activeCallRef.current.callId !== next.callId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話中です。現在の通話を終了してから発信してください", kind: "discord" } }));
        return;
      }
      setActiveCall({ ...next, autoStart: true, isCaller: true });
    };
    window.addEventListener("app:start-call", handler);
    return () => window.removeEventListener("app:start-call", handler);
  }, []);

  // 2026-11-24 calls-persist A: フルスクリーン内バーからの終了要求。
  // activeCall を null にすると CallModal がアンマウントされ、その
  // クリーンアップが endCall()（call:leave 送信＋メディア停止）を呼ぶ。
  useEffect(() => {
    const onEndReq = () => setActiveCall(null);
    window.addEventListener("app:call-end-request", onEndReq);
    return () => window.removeEventListener("app:call-end-request", onEndReq);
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

  // 2026-12-11 連続スイープ 1341 通話 #4: 着信中に受信側がタブを閉じる／
  // リロードすると、発信側へ何も伝わらず60秒間「呼び出し中…」が続く。
  // CallModal の発信側 call:cancel（beforeunload／pagehide）と対称に、
  // 着信表示中だけ call:decline を送る。着信中でないときは何も送らない
  // （incomingRef で最新状態を見る）。PATCH end は送らない（リロード時の
  // 誤記録になるため。CallModal の sendCancel と同じ）。
  // ソケットの emit はページ破棄時に届かない場合があるベストエフォート
  // （CallModal の sendCancel と同じ）。
  useEffect(() => {
    const sendDecline = () => {
      const target = incomingRef.current;
      if (!target) return;
      try { getSocket().emit("call:decline", { to: target.from, callId: target.callId }); } catch {}
    };
    window.addEventListener("beforeunload", sendDecline);
    window.addEventListener("pagehide", sendDecline);
    return () => {
      window.removeEventListener("beforeunload", sendDecline);
      window.removeEventListener("pagehide", sendDecline);
    };
  }, []);

  const acceptCall = async () => {
    const target = incomingRef.current;
    if (!target) return;
    // 2026-12-12 連続スイープ 2141 通話 #4: 応答／拒否の実行中は二重に
    // 走らせない (バナーの連打・応答と拒否の同時押し対策)。
    // 別通話の拒否 PATCH が残っているだけなら、この着信の応答は通す。
    if (respondingRef.current && (respondingRef.current.callId === target.callId || respondingRef.current.action === "accept")) return;
    respondingRef.current = { callId: target.callId, action: "accept" };
    try {
    // 2026-11-22 1341 #1: ボイスチャンネル参加中のまま DM通話に応答すると
    // 両方のマイクが生きる。応答前にボイス側へ退出要求を送る
    // （VoiceCallContext が app:voice-leave を受けて leave() する）。
    window.dispatchEvent(new CustomEvent("app:voice-leave"));
    // フルスクリーン中に応答した場合、通話画面（CallModal）はフルスクリーン要素の
    // 外側にあるため見えない。先にフルスクリーンを抜けてから通話を開始する。
    try {
      if (typeof document !== "undefined" && document.fullscreenElement) await document.exitFullscreen();
    } catch {}
    // 2026-12-07 blitz I班 #13: ポインターロック中（Fortnite 等）は
    // 着信バナーが押せないため、応答時にロックも外す（FortniteGame 側でも
    // 着信時に自動解除する。こちらはロック中の応答経路の保険）。
    try {
      if (typeof document !== "undefined" && document.pointerLockElement) document.exitPointerLock();
    } catch {}
    // 2026-12-07 連続スイープ 2141 #4: answer PATCH は握りつぶさない。
    // 失敗したまま通話を始めると、終了時に未応答として missed へ変換され、
    // 実際に通話したのに「不在着信 0:00」になる。最大3回まで1秒間隔で再送し、
    // それでも失敗したら CallModal の接続時 PATCH (発信側以外は answeredRef
    // 未設定のため接続時に送られる) に任せる。
    let answered = false;
    let callGone = false;
    for (let attempt = 0; attempt < 3 && !answered; attempt++) {
      // 2026-12-12 連続スイープ 2141 通話 #4: 待機中にキャンセル／拒否
      // されたら (incomingRef が消えた／別通話になったら) リトライも
      // 通話開始もしない。
      if (incomingRef.current?.callId !== target.callId) { callGone = true; break; }
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1000));
      if (incomingRef.current?.callId !== target.callId) { callGone = true; break; }
      try {
        const res = await fetch(`/api/dm/${target.from}/call`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId: target.callId, action: "answer" }),
        });
        // 409 = 通話ログが既に終了 (キャンセル／拒否／不在) していて
        // 応答できない。リトライしても復活しないため即座に諦める。
        // 通信失敗・5xx は従来どおりリトライし、最終失敗時は CallModal の
        // 接続時 PATCH に任せて通話を始める。
        if (res.status === 409) { callGone = true; break; }
        answered = res.ok;
      } catch {}
    }
    // 2026-12-12 連続スイープ 2141 通話 #4: 完了時に着信がまだ同じ
    // callId で存続しているか再確認する。キャンセル／拒否済みなら
    // setActiveCall しない (通話の復活防止)。新しい着信が来ている
    // 場合はそちらのバナーを消さない。
    if (callGone || incomingRef.current?.callId !== target.callId) {
      if (incomingRef.current?.callId === target.callId) clearIncoming(target.callId);
      return;
    }
    setActiveCall({ callId: target.callId, partnerUserId: target.from, partnerName: target.fromName, video: target.video, autoStart: true, isCaller: false });
    clearIncoming(target.callId);
    } finally {
      if (respondingRef.current?.callId === target.callId && respondingRef.current.action === "accept") {
        respondingRef.current = null;
      }
    }
  };
  const declineCall = async () => {
    const target = incomingRef.current;
    if (!target) return;
    // 2026-12-12 連続スイープ 2141 通話 #4: 拒否の二重実行は弾く。
    // ただし応答実行中 (answer PATCH 待機中) の拒否は割り込ませる:
    // 先に着信を消すことで acceptCall 側の完了時再確認が通話開始を
    // 取りやめる (拒否が勝つ)。応答 PATCH が先に成功していた場合も、
    // こちらの end PATCH (declined) と call:decline で相手側は終了する。
    if (respondingRef.current?.action === "decline" && respondingRef.current.callId === target.callId) return;
    respondingRef.current = { callId: target.callId, action: "decline" };
    try {
      getSocket().emit("call:decline", { to: target.from, callId: target.callId });
      clearIncoming(target.callId);
      try {
        await fetch(`/api/dm/${target.from}/call`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId: target.callId, action: "end", status: "declined" }),
        });
      } catch {}
    } finally {
      if (respondingRef.current?.callId === target.callId && respondingRef.current.action === "decline") {
        respondingRef.current = null;
      }
    }
  };

  return (
    <>
      {activeCall && (
        <CallModal
          key={activeCall.callId}
          callId={activeCall.callId}
          myUserId={meId}
          partnerUserId={activeCall.partnerUserId}
          partnerName={activeCall.partnerName}
          video={activeCall.video}
          autoStart={activeCall.autoStart}
          isCaller={activeCall.isCaller}
          floating={inGames || dmMinimized}
          onMinimize={inGames ? undefined : () => setDmMinimized(true)}
          onRestoreFullscreen={dmMinimized && !inGames ? () => setDmMinimized(false) : undefined}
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
  // 2026-11-22 05:41 #12: 通話中に別の相手へ発信しようとしたら弾く。
  // 弾かないと call:invite だけが新しい相手へ届き、呼び出し側は古い通話の
  // モーダルのままになる (key 付きの再マウントだけでは旧通話の終了通知が
  // 旧相手へ届かないため、発信自体を止めるのが正しい)。同じ callId の
  // 再送 (再試行) は通す。発信元 (DMページ) も POST 前に isCallActive() で弾く。
  if (activeCallIdForGuard && existingCallId !== activeCallIdForGuard) {
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話中です。現在の通話を終了してから発信してください", kind: "discord" } }));
    return activeCallIdForGuard;
  }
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
      // 2026-11-23 1341 #1: 409 (通話中の二重発信ガード) のときだけは
      // フォールバック発信しない。クライアント生成 callId で invite すると
      // サーバー側の call:invite ガードに捨てられ、発信側だけ呼び出し中
      // モーダルが残る。throw し、呼び出し元 (GameVideoCall の catch) が
      // 通話開始失敗として扱う (DM画面は既存 callId を渡すためここは通らない)。
      if (res.status === 409) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "通話中です。現在の通話を終了してから発信してください", kind: "discord" } }));
        throw new Error("already-in-call");
      }
      // 2026-11-24 calls-persist D-14: 409 以外の !res.ok（403 非フレンド／
      // ブロック、429、500）でもフォールバック発信しない。サーバーは
      // 通話できない相手への invite を捨てるため、フォールバックすると
      // 相手に届かないのに発信側だけ「呼び出し中…」が60秒続く空呼び出しに
      // なる。throw し、呼び出し元が通話開始失敗として扱う。
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "通話を開始できませんでした", kind: "discord" } }));
        throw new Error("call-start-failed");
      }
      if (data?.callId) callId = data.callId;
    } catch (e) {
      if (e instanceof Error && (e.message === "already-in-call" || e.message === "call-start-failed")) throw e;
      // 2026-11-24 calls-persist D-14: ネットワークエラー等で POST の成否が
      // 不明な場合もフォールバック発信しない（POST がサーバー側で成功して
      // いた場合、ログだけ残り相手は70秒バックストップで消える。空呼び出し
      // よりはましなため throw する）。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話を開始できませんでした", kind: "discord" } }));
      throw new Error("call-start-failed");
    }
  }
  if (!callId) callId = [myUserId, toUserId].sort().join("-") + "-" + Date.now();
  // 2026-11-22 1341 #1: 発信時もボイスチャンネル参加中なら抜ける。
  // 抜けずに発信すると acceptCall 側と同じく両方のマイクが生きる。
  // 2026-11-26 0541 #3 [Low]: 退出は POST 成功後 (callId 確定後) に移した。
  // 以前は POST の前に抜けていたため、POST が 403/429/500/通信失敗で
  // throw すると通話は始まっていないのにボイスチャンネルから無言で
  // 抜けてしまっていた。existingCallId 付きの DM画面経路は POST 済みの
  // ため従来どおりここで抜ける (呼び出し方の変更なし)。
  window.dispatchEvent(new CustomEvent("app:voice-leave"));
  getSocket().emit("call:invite", { to: toUserId, callId, video });
  window.dispatchEvent(new CustomEvent("app:start-call", { detail: { callId, partnerUserId: toUserId, partnerName: toName, video } }));
  return callId;
}
