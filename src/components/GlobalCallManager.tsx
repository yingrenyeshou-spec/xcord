"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import { getSocket } from "@/lib/socket";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";

// PERF-1207-A: CallModal (useWebRTCCall・通話画面全体) は通話が始まるまで
// 読まない。従来は静的 import のため (main) レイアウトの共有チャンクに入り、
// 通話を使わないページの初期 JS を押し上げていた。activeCall があるときだけ
// 描画されるので、遅延読み込みで十分 (応答時のチャンク取得は通話確立より速い)。
const CallModal = dynamic(() => import("./CallModal"), { ssr: false });
// 2026-12-16 日次 #5: フルスクリーン内バナー/通話バー。専用ホストを
// 持たないゲーム (Fortnite/リズム/マリオ等) でも着信に応答できるよう、
// GlobalCallManager がフルスクリーン要素へポータルで差し込む。
const TopBannerCenter = dynamic(() => import("./TopBannerCenter"), { ssr: false });
const FullscreenCallBar = dynamic(() => import("./FullscreenCallBar"), { ssr: false });
import {
  BANNER_EVENTS,
  clearIncomingCall,
  emitIncomingCall,
  type IncomingCallInfo,
} from "@/lib/bannerBus";
import { startRingtone, stopRingtone } from "@/lib/ringtone";
import { closeOsNotification, showOsNotification } from "@/lib/osNotify";
import { isDnd } from "@/lib/dndState";
import {
  callAudioConstraints,
  callVideoConstraints,
  getUserMediaWithSavedMicFallback,
  getUserMediaWithSavedVideoFallback,
} from "@/lib/callDevices";
import { callMediaErrorMessage } from "@/lib/callMediaError";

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
// 2026-12-14 連続スイープ 1341 #10: 着信鳴動中もモジュール級で
// 保持する。従来は発信ガードが activeCall しか見ず、着信中に
// 別相手へ発信すると着信バナー・着信音が残り続け、着信に応答
// すると activeCall が差し替わって発信側が宙ぶらりんになった。
let incomingCallIdForGuard: string | null = null;
let incomingFromForGuard: string | null = null;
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

/** 現在 DM通話中かどうか (発信ガード用)。
 * 2026-12-14 連続スイープ 1341 #10: 着信鳴動中も含める。DMページは
 * POST 前にこれで弾くため、着信中の発信で呼び出しログだけが
 * 先行作成されることも防げる。 */
export function isCallActive(): boolean {
  return !!activeCallIdForGuard || !!incomingCallIdForGuard;
}

/** 着信鳴動中かどうか (発信ガード用)。 */
export function isIncomingCallRinging(): boolean {
  return !!incomingCallIdForGuard;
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
  // 2026-12-16 日次 #5: 専用ホスト (Fighter/Clicker) が無い
  // フルスクリーン要素を覚え、そこへバナー/通話バーをポータルする。
  const [fullscreenHost, setFullscreenHost] = useState<Element | null>(null);
  useEffect(() => {
    const update = () => {
      const el = document.fullscreenElement;
      if (!el || el.querySelector("[data-fullscreen-call-host]")) {
        setFullscreenHost(null);
        return;
      }
      // video/canvas 単体が対象だと子要素を表示できないため対象外。
      if (el.tagName === "VIDEO" || el.tagName === "CANVAS" || el.tagName === "IMG") {
        setFullscreenHost(null);
        return;
      }
      setFullscreenHost(el);
    };
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  // onIncoming は meId 依存の effect 内で登録されるため、state を直接見ると
  // マウント時の古い値を掴む。最新の通話状態は ref 経由で見る。
  const incomingRef = useRef(incoming);
  const activeCallRef = useRef(activeCall);
  useEffect(() => { incomingRef.current = incoming; }, [incoming]);
  useEffect(() => { activeCallRef.current = activeCall; }, [activeCall]);
  // 2026-12-13 連続スイープ 2141 #49: activeCall の変更は全経路ここを通し、
  // ref と二重発信ガード用モジュール変数を同期的に更新する。effect 同期
  // だけだと応答直後（effect 反映前）の別着信を話し中拒否できなかった。
  const applyActiveCall = (next: typeof activeCall) => {
    activeCallRef.current = next;
    activeCallIdForGuard = next?.callId ?? null;
    activeCallNameForGuard = next?.partnerName ?? null;
    setActiveCall(next);
  };
  // busy 自動拒否の PATCH は1通話につき1回だけ（発信側が5秒おきに再送してくるため）
  const busyDeclinedRef = useRef<Set<string>>(new Set());
  // 2026-12-12 連続スイープ 2141 通話 #4: 応答／拒否の実行中ガード。
  // acceptCall は answer PATCH のリトライで最大数秒かかるため、その間の
  // 二重応答・応答後の拒否・拒否後の応答をここで一元管理する。
  // 拒否だけは応答実行中でも割り込める (拒否が勝つ。下記 declineCall)。
  const respondingRef = useRef<{ callId: string; action: "accept" | "decline" } | null>(null);
  // 2026-12-13 連続スイープ 0541 #30: 応答／拒否の処理中表示用。
  // acceptCall は answer PATCH のリトライで数秒かかり、その間バナーが
  // 無反応に見えて連打されていた。respondingRef の表示版。
  const [responding, setResponding] = useState<"accept" | "decline" | null>(null);
  // 2026-12-13 連続スイープ 0541 #28: 着信の最終受信時刻（発信側の5秒おき
  // 再 invite で更新）。ソケット再接続後に新しい invite が来なければ、
  // 切断中にキャンセルされた着信としてバナーを消す判定に使う。
  const lastIncomingAtRef = useRef(0);
  // 2026-12-14 連続スイープ 2141 次点: 着信70秒バックストップの
  // 起点。同一 callId のカメラ再招待で incoming オブジェクトが
  // 差し替わるたびにタイマーがリセットされていたため、初回受信
  // 時刻を callId と対で保持する。
  const incomingSinceRef = useRef<{ callId: string; since: number } | null>(null);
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

  // 2026-12-14 連続スイープ 1341 #10: 着信の変更は全経路ここを通し、
  // ref と発信ガード用モジュール変数を同期的に更新する
  // (applyActiveCall と同じ流儀。effect 同期だけだと着信直後の
  // 発信を弾けない)。
  const applyIncoming = (next: IncomingCallInfo | null) => {
    incomingRef.current = next;
    incomingCallIdForGuard = next?.callId ?? null;
    incomingFromForGuard = next?.from ?? null;
    setIncoming(next);
  };

  const clearIncoming = (callId?: string) => {
    // callId が指定され、今の着信と違う場合は何もしない（古い通話の
    // キャンセルが新しい着信のバナー・着信音を消さないようにする）
    const current = incomingRef.current;
    if (callId && current?.callId && current.callId !== callId) return;
    // 2026-11-24 calls-persist N-3: 着信バナーと一緒に OS ネイティブ通知も閉じる。
    if (current?.callId) closeOsNotification(`call-${current.callId}`);
    if (callId) closeOsNotification(`call-${callId}`);
    // 2026-12-16 日次 #14: Web Push の着信通知 (tag=call-dm-<発信者>) も
    // SW へ閉じさせる。応答/拒否/キャンセル後も「着信中」が残らないように。
    try {
      const tags = [
        ...(current?.from ? [`call-dm-${current.from}`] : []),
        ...(current?.callId ? [`call-${current.callId}`] : []),
        ...(callId ? [`call-${callId}`] : []),
      ];
      if (tags.length > 0 && "serviceWorker" in navigator) {
        void navigator.serviceWorker.getRegistration("/sw.js").then((reg) => {
          reg?.active?.postMessage({ type: "close-notifications", tags });
        }).catch(() => {});
      }
    } catch {}
    // 2026-12-12 連続スイープ 2141 通話 #4: ref も同期的に落とす。
    // state→ref の effect 同期だけだと、キャンセル直後に完了した
    // acceptCall の再確認が古い着信を見て通話を復活させてしまう。
    applyIncoming(null);
    clearIncomingCall(callId);
    stopRingtone();
  };

  // 2026-12-13 連続スイープ 0541 #28: 着信時の OS 通知＋バイブ。
  // socket 経路（call:incoming）とフォールバック経路（dm:call-log）の
  // 両方から呼ぶ。同じ着信で両経路が来ても2回目は current 一致で
  // 早期 return するため二重には出ない。
  const notifyIncomingOs = (info: IncomingCallInfo) => {
    if (typeof window === "undefined") return;
    // OS 通知は osNotify 経由で参照を保持し、clearIncoming で close() できる。
    if ("Notification" in window && document.hidden && Notification.permission === "granted") {
      showOsNotification(
        `${info.fromName || "だれか"} から着信`,
        info.video ? "ビデオ通話の着信です" : "音声通話の着信です",
        `call-${info.callId || "incoming"}`,
      );
    }
    navigator.vibrate?.([180, 120, 180, 120, 260]);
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
        if (current.callId === data?.callId) {
          // 2026-12-13 連続スイープ 0541 #28: 再接続後の生存確認用に
          // 最終受信時刻だけ更新する。
          if (incomingRef.current?.callId === data?.callId) {
            lastIncomingAtRef.current = Date.now();
            // 2026-12-13 連続スイープ 2141 #51: 呼び出し中のカメラON/OFFは
            // 再招待の video フラグで届く。同一 callId の再 invite では
            // video だけ更新し、バナーの音声／ビデオ表示を追従させる。
            if (incomingRef.current.video !== !!data?.video) {
              const updated = { ...incomingRef.current, video: !!data?.video };
              applyIncoming(updated);
              emitIncomingCall(updated);
            }
          }
          return;
        }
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
      applyIncoming(info);
      lastIncomingAtRef.current = Date.now();
      emitIncomingCall(info);
      startRingtone(info.callId);
      notifyIncomingOs(info);
    };
    const onCancelled = ({ callId }: any = {}) => {
      // 2026-12-13 連続スイープ 0541 #28: 相手のキャンセルを無言で
      // 閉じない。応答済み（activeCall あり）なら終了として、着信表示中
      // だけなら取り消しとして知らせる。別通話のキャンセルでは出さない。
      const hadActive = !!activeCallRef.current && (!callId || activeCallRef.current.callId === callId);
      const hadIncoming = !!incomingRef.current && (!callId || incomingRef.current.callId === callId);
      clearIncoming(callId);
      if (!callId || activeCallRef.current?.callId === callId) applyActiveCall(null);
      if (hadActive) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "相手が通話を終了しました" } }));
      } else if (hadIncoming) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "相手が発信を取り消しました" } }));
      }
    };
    const onDeclined = ({ callId }: any = {}) => {
      const current = activeCallRef.current;
      if (!callId || current?.callId === callId) applyActiveCall(null);
      // 2026-12-13 連続スイープ 0541 #28: 相手の拒否を無言で閉じない
      // （話し中拒否も同じ文言。理由はサーバーから届かないため断定しない）。
      if (current && (!callId || current.callId === callId)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "相手が通話に出られませんでした" } }));
      }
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

    // 2026-12-13 連続スイープ 0541 #28: 着信中にソケットが切れると
    // call:cancelled を取りこぼし、70秒バックストップまで鳴り続けた。
    // 発信側は5秒おきに invite を再送するため、再接続後12秒待っても
    // 新しい invite が来なければ切断中にキャンセルされたとみなして消す
    // （まだ呼び出し中なら再送で lastIncomingAtRef が更新される）。
    // 切断が12秒続いた場合も消す（再接続後に invite が来れば再表示される）。
    let disconnectTimer: number | undefined;
    let reconnectCheckTimer: number | undefined;
    const onSocketDisconnect = () => {
      window.clearTimeout(disconnectTimer);
      if (!incomingRef.current) return;
      disconnectTimer = window.setTimeout(() => {
        if (incomingRef.current) clearIncoming(incomingRef.current.callId);
      }, 12_000);
    };
    const onSocketConnect = () => {
      window.clearTimeout(disconnectTimer);
      const target = incomingRef.current;
      if (!target) return;
      const connectedAt = Date.now();
      window.clearTimeout(reconnectCheckTimer);
      reconnectCheckTimer = window.setTimeout(() => {
        if (incomingRef.current?.callId === target.callId && lastIncomingAtRef.current < connectedAt) {
          clearIncoming(target.callId);
        }
      }, 12_000);
    };
    s.on("disconnect", onSocketDisconnect);
    s.on("connect", onSocketConnect);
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
      window.clearTimeout(disconnectTimer);
      window.clearTimeout(reconnectCheckTimer);
      s.off("disconnect", onSocketDisconnect);
      s.off("connect", onSocketConnect);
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
        if (current?.callId === d.callId) {
          // 2026-12-13 連続スイープ 2141 #51: socket 経路と同じく、
          // 同一 callId では video フラグだけ更新する。
          if (incomingRef.current?.callId === d.callId && incomingRef.current.video !== !!d.video) {
            const updated = { ...incomingRef.current, video: !!d.video };
            applyIncoming(updated);
            emitIncomingCall(updated);
          }
          return;
        }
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
        applyIncoming(info);
        lastIncomingAtRef.current = Date.now();
        emitIncomingCall(info);
        startRingtone(info.callId);
        // 2026-12-13 連続スイープ 0541 #28: フォールバック経路でも
        // socket 経路と同じ OS 通知・バイブを出す（従来はバナーと
        // 着信音だけで、画面を見ていないと気づけなかった）。
        notifyIncomingOs(info);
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
    if (!activeCall) {
      activeCallDeafenedForGuard = false;
      // 2026-12-13 連続スイープ 0541 #30: ミュート・通話時間も初期値へ
      // 戻す。残すと次回通話の開始イベントに前回値が載り、フルスクリーン
      // バーへ前回の状態が一瞬表示される。
      activeCallAudioEnabledForGuard = true;
      activeCallElapsedForGuard = 0;
    }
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
      // 2026-12-14 連続スイープ 1341 #10: 着信鳴動中に別通話の
      // 発信が来たら弾く (startOutgoingCall 側ガードの裏側。直接
      // app:start-call を送る経路でも着信と発信を両立させない)。
      // 既に invite が飛んでいる可能性があるため相手へ cancel も送る。
      if (incomingRef.current && next?.callId && incomingRef.current.callId !== next.callId) {
        if (next.partnerUserId) getSocket().emit("call:cancel", { to: next.partnerUserId, callId: next.callId });
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "着信中です。応答か拒否してから発信してください", kind: "discord" } }));
        return;
      }
      // 2026-12-13 連続スイープ 2141 #14: 同一 callId の着信が残っている
      // 状態で発信が始まったら、着信バナー・着信音を先に消す。残すと
      // 「拒否」で成立した通話まで切れてしまう。
      if (next?.callId && incomingRef.current?.callId === next.callId) clearIncoming(next.callId);
      applyActiveCall({ ...next, autoStart: true, isCaller: true });
    };
    window.addEventListener("app:start-call", handler);
    return () => window.removeEventListener("app:start-call", handler);
  }, []);

  // 2026-11-24 calls-persist A: フルスクリーン内バーからの終了要求。
  // activeCall を null にすると CallModal がアンマウントされ、その
  // クリーンアップが endCall()（call:leave 送信＋メディア停止）を呼ぶ。
  useEffect(() => {
    const onEndReq = () => applyActiveCall(null);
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
  const incomingCallId = incoming?.callId;
  useEffect(() => {
    if (!incomingCallId) { incomingSinceRef.current = null; return; }
    if (incomingSinceRef.current?.callId !== incomingCallId) {
      incomingSinceRef.current = { callId: incomingCallId, since: Date.now() };
    }
    const id = incomingCallId;
    const remaining = Math.max(0, 70_000 - (Date.now() - incomingSinceRef.current.since));
    const t = window.setTimeout(() => {
      clearIncoming(id);
    }, remaining);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingCallId]);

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
    // 2026-12-13 連続スイープ 2141 #14: 既に同じ callId で通話が成立して
    // いるなら着信表示だけ消す（answer PATCH の再送・二重開始をしない）。
    if (activeCallRef.current?.callId === target.callId) {
      clearIncoming(target.callId);
      return;
    }
    // 2026-12-12 連続スイープ 2141 通話 #4: 応答／拒否の実行中は二重に
    // 走らせない (バナーの連打・応答と拒否の同時押し対策)。
    // 別通話の拒否 PATCH が残っているだけなら、この着信の応答は通す。
    if (respondingRef.current && (respondingRef.current.callId === target.callId || respondingRef.current.action === "accept")) return;
    respondingRef.current = { callId: target.callId, action: "accept" };
    setResponding("accept");
    try {
    // 2026-12-13 1341 #21: ボイス退出 (app:voice-leave) はここでは送らない。
    // answer PATCH 待機中にキャンセル／拒否されると DM通話に入れないのに
    // ボイスだけ退出してしまうため、着信存続確認後・setActiveCall 直前に送る。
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
    // 2026-12-15 連続スイープ 0541 #16: answer PATCH (answeredAt 確定)
    // の前にマイク取得を確認する。従来は応答確定後に CallModal で
    // マイク拒否が判明し、発信側は60秒待ち・履歴は「通話完了」になった。
    // ここで失敗したら応答せず拒否として即座に相手へ返す。カメラだけ
    // 失敗した場合は音声のみで応答する (CallModal のフォールバックと同型)。
    // 取得したトラックは確認用にすぐ止める (本取得は CallModal が行う)。
    try {
      const probe = await getUserMediaWithSavedMicFallback(() =>
        getUserMediaWithSavedVideoFallback(() =>
          navigator.mediaDevices.getUserMedia({
            video: callVideoConstraints(target.video),
            audio: callAudioConstraints(),
          }),
        ),
      ).catch(async (e) => {
        if (!target.video) throw e;
        return getUserMediaWithSavedMicFallback(() =>
          navigator.mediaDevices.getUserMedia({
            video: false,
            audio: callAudioConstraints(),
          }),
        );
      });
      probe.getTracks().forEach((t) => t.stop());
    } catch (e) {
      if (incomingRef.current?.callId === target.callId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: callMediaErrorMessage(e), kind: "discord" } }));
        getSocket().emit("call:decline", { to: target.from, callId: target.callId });
        clearIncoming(target.callId);
        try {
          await fetch(`/api/dm/${target.from}/call`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ callId: target.callId, action: "end", status: "declined" }),
          });
        } catch {}
      }
      return;
    }
    // マイク確認の待機中にキャンセル／拒否されていたら応答しない。
    if (incomingRef.current?.callId !== target.callId) return;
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
        // 2026-12-14 連続スイープ 2141 #7: 401/403/404/400 も確定
        // エラー (ブロック・未認証・通話ログ無し等) で、リトライや
        // CallModal の接続時 PATCH では復活しない。従来は通信失敗
        // 扱いで通話へ入り、ボイスからも退出してしまったため、
        // 409 と同様に中断する。通信失敗・429・5xx は従来どおり
        // リトライし、最終失敗時は CallModal の接続時 PATCH に
        // 任せて通話を始める。
        if ([400, 401, 403, 404, 409].includes(res.status)) {
          callGone = true;
          const data = await res.json().catch(() => ({}));
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "通話に応答できませんでした", kind: "discord" } }));
          break;
        }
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
    // 2026-12-13 1341 #21: answer 試行と着信存続確認が済み、実際に
    // DM通話へ入る直前にボイス側へ退出要求を送る (両マイク同時稼働防止。
    // answer PATCH が最終失敗でも CallModal の接続時 PATCH に任せて通話へ
    // 入る既存フォールバックでは、ここで退出しないと両方生きてしまう)。
    window.dispatchEvent(new CustomEvent("app:voice-leave"));
    applyActiveCall({ callId: target.callId, partnerUserId: target.from, partnerName: target.fromName, video: target.video, autoStart: true, isCaller: false });
    clearIncoming(target.callId);
    } finally {
      if (respondingRef.current?.callId === target.callId && respondingRef.current.action === "accept") {
        respondingRef.current = null;
        setResponding(null);
      }
    }
  };
  const declineCall = async () => {
    const target = incomingRef.current;
    if (!target) return;
    // 2026-12-13 連続スイープ 2141 #14: 既に同じ callId で通話が成立して
    // いるなら着信表示だけ消す。call:decline＋PATCH end declined を送ると
    // 成立した通話が切れてしまう。
    if (activeCallRef.current?.callId === target.callId) {
      clearIncoming(target.callId);
      return;
    }
    // 2026-12-12 連続スイープ 2141 通話 #4: 拒否の二重実行は弾く。
    // ただし応答実行中 (answer PATCH 待機中) の拒否は割り込ませる:
    // 先に着信を消すことで acceptCall 側の完了時再確認が通話開始を
    // 取りやめる (拒否が勝つ)。応答 PATCH が先に成功していた場合も、
    // こちらの end PATCH (declined) と call:decline で相手側は終了する。
    if (respondingRef.current?.action === "decline" && respondingRef.current.callId === target.callId) return;
    respondingRef.current = { callId: target.callId, action: "decline" };
    setResponding("decline");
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
        setResponding(null);
      }
    }
  };

  return (
    <>
      {/* 2026-12-16 日次 #5: 専用ホストの無いフルスクリーン内へ着信バナーと通話バーを出す。 */}
      {fullscreenHost && createPortal(
        <>
          <TopBannerCenter placement="fullscreen" />
          <FullscreenCallBar />
        </>,
        fullscreenHost
      )}
      {/* 2026-12-13 連続スイープ 0541 #30: 応答／拒否の処理中表示。
          バナー自体（TopBannerCenter）は所有外のため、ここで小さな
          ピルを重ねる。フルスクリーン中は要素外で見えない場合があるが、
          通常画面では無反応に見える問題を解消する。 */}
      {responding && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[130] pointer-events-none rounded-full bg-neutral-900/95 text-white text-sm px-4 py-2 shadow-2xl ring-1 ring-white/10 flex items-center gap-2" role="status" aria-live="polite">
          <span className="w-3.5 h-3.5 rounded-full border-2 border-white/30 border-t-white animate-spin" />
          {responding === "accept" ? "応答しています…" : "拒否しています…"}
        </div>
      )}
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
          onEnd={() => {
            // 2026-12-13 連続スイープ 2141 #49: 旧モーダルの cleanup が
            // 遅れて呼んでも、新しい通話まで消さないよう callId を照合する。
            if (activeCallRef.current?.callId === activeCall.callId) applyActiveCall(null);
          }}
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
  // 2026-12-14 連続スイープ 1341 #10: 着信鳴動中は別相手への発信を
  // 弾く。同一 callId (着信ログ再利用) のみ通し、着信表示は
  // app:start-call ハンドラが消す。DMページ経由は POST 済みの
  // 呼び出しログが残るため、ここで cancelled へ倒してから返す
  // (throw すると呼び出し元が await しておらず未処理 rejection
  // になる)。ログ未作成の経路は throw し、呼び出し元に失敗を伝える。
  const blockForIncoming = async (createdCallId?: string): Promise<boolean> => {
    if (!incomingCallIdForGuard) return false;
    const targetCallId = createdCallId || existingCallId;
    if (targetCallId && targetCallId === incomingCallIdForGuard) return false;
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: incomingFromForGuard === toUserId ? "相手から着信中です。着信に応答してください" : "着信中です。応答か拒否してから発信してください", kind: "discord" } }));
    if (targetCallId) {
      await fetch(`/api/dm/${toUserId}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: targetCallId, action: "end", status: "cancelled" }),
      }).catch(() => {});
    }
    return true;
  };
  const ringingCallId = incomingCallIdForGuard;
  if (await blockForIncoming()) {
    if (existingCallId) return ringingCallId as string;
    throw new Error("incoming-call-ringing");
  }
  let callId = existingCallId || "";
  let effectiveVideo = video;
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
      // 2026-12-16 連続スイープ 0541 #15: 相手が先に発信していた
      // (incoming:true) 場合は発信せず着信応答へ誘導する。両者発信者に
      // なると誰も応答せず不在着信化していた。
      if (data?.incoming) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "相手から着信中です。着信に応答してください", kind: "discord" } }));
        throw new Error("incoming-call-ringing");
      }
      if (data?.alreadyRinging && typeof data?.video === "boolean") effectiveVideo = data.video;
      if (data?.callId) callId = data.callId;
    } catch (e) {
      if (e instanceof Error && (e.message === "already-in-call" || e.message === "call-start-failed" || e.message === "incoming-call-ringing")) throw e;
      // 2026-11-24 calls-persist D-14: ネットワークエラー等で POST の成否が
      // 不明な場合もフォールバック発信しない（POST がサーバー側で成功して
      // いた場合、ログだけ残り相手は70秒バックストップで消える。空呼び出し
      // よりはましなため throw する）。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話を開始できませんでした", kind: "discord" } }));
      throw new Error("call-start-failed");
    }
  }
  if (!callId) callId = [myUserId, toUserId].sort().join("-") + "-" + Date.now();
  // 2026-12-14 連続スイープ 1341 #10: POST 待機中に着信が始まった
  // 場合も invite 前に弾く (作成済みログは cancelled へ倒す)。
  const ringingCallIdAfterPost = incomingCallIdForGuard;
  if (await blockForIncoming(callId)) {
    if (existingCallId) return ringingCallIdAfterPost as string;
    throw new Error("incoming-call-ringing");
  }
  // 2026-11-22 1341 #1: 発信時もボイスチャンネル参加中なら抜ける。
  // 抜けずに発信すると acceptCall 側と同じく両方のマイクが生きる。
  // 2026-11-26 0541 #3 [Low]: 退出は POST 成功後 (callId 確定後) に移した。
  // 以前は POST の前に抜けていたため、POST が 403/429/500/通信失敗で
  // throw すると通話は始まっていないのにボイスチャンネルから無言で
  // 抜けてしまっていた。existingCallId 付きの DM画面経路は POST 済みの
  // ため従来どおりここで抜ける (呼び出し方の変更なし)。
  window.dispatchEvent(new CustomEvent("app:voice-leave"));
  getSocket().emit("call:invite", { to: toUserId, callId, video: effectiveVideo });
  window.dispatchEvent(new CustomEvent("app:start-call", { detail: { callId, partnerUserId: toUserId, partnerName: toName, video: effectiveVideo } }));
  return callId;
}
