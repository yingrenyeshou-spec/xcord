"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useVoiceChannel, VoicePeer, VoiceCallEvent } from "@/hooks/useVoiceChannel";
import { getSocket } from "@/lib/socket";
import { setActivitySource } from "@/lib/activity";
import { callMediaErrorMessage, isMediaError } from "@/lib/callMediaError";

interface VoiceCallTarget {
  channelId: string;
  channelName: string;
  // グループ通話では null（仮想ルーム group:<id>）。
  serverId: string | null;
}

interface VoiceCallContextValue {
  joined: boolean;
  joining: boolean;
  localStream: MediaStream | null;
  /** 自分の画面共有トラックだけを入れたストリーム（共有中でなければ null）。 */
  localScreenStream: MediaStream | null;
  peers: VoicePeer[];
  /** 2026-12-16 日次 #13: ブロック関係のある相手 (双方向)。常駐音声層が自動ミュートする。 */
  blockedPeerIds: Set<string>;
  videoEnabled: boolean;
  audioEnabled: boolean;
  screenSharing: boolean;
  deafened: boolean;
  /** 通話の経過秒数（ボイスチャンネル参加中のみ進む）。 */
  callElapsedSec: number;
  /** 直近の参加・退出イベント（最大3件・6秒で消える）。 */
  callEvents: VoiceCallEvent[];
  /** DM通話中かどうか (GlobalCallManager が app:dm-call-state で知らせる)。 */
  dmCallActive: boolean;
  noiseSuppression: boolean;
  toggleNoiseSuppression: () => void;
  pttEnabled: boolean;
  setPttEnabled: (next: boolean) => void;
  pttActive: boolean;
  setStageAudience: (next: boolean) => void;
  /** ステージの聴衆かどうか (チャンネル画面・常駐バーが映像ボタンを隠すために読む)。 */
  stageAudience: boolean;
  /** 降格時の強制ミュート (PTT 中でもトラックを直接 off にする)。 */
  forceMuteAudio: () => void;
  channelId: string | null;
  channelName: string | null;
  serverId: string | null;
  join: (
    target: VoiceCallTarget,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => Promise<boolean>;
  leave: () => void;
  toggleVideo: () => void;
  toggleAudio: () => void;
  toggleScreenShare: () => void;
  /** 2026-11-25 班C：ゲーム画面共有（同じタブのゲーム canvas を直接共有。
   * ゲームが無い場合は toggleScreenShare＝ピッカーにフォールバック）。 */
  shareGameScreen: () => void;
  toggleDeafen: () => void;
  /** 2026-12-10 連続スイープ 0541 通話 #15: 通話中のマイク／カメラ切替
   * （replaceTrack で差し替え。失敗しても通話は続く）。 */
  switchAudioInput: (deviceId: string) => Promise<boolean>;
  switchVideoInput: (deviceId: string) => Promise<boolean>;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);

// レイアウトに1つだけ配置し、どのページに遷移してもボイスチャット接続が切れないようにする
export function VoiceCallProvider({ children }: { children: React.ReactNode }) {
  // #13 (2026-11-21): デフン状態は useVoiceChannel より先に作り、フックへ渡す
  // （サウンドボードの再生可否の判定に使う）。
  const [deafened, setDeafened] = useState(false);
  // 2026-12-16 日次 #13: サーバーボイスでもブロック相手の声・
  // サウンドボード・発言リングを届かせない (ローカル自動ミュート)。
  const [blockedPeerIds, setBlockedPeerIds] = useState<Set<string>>(new Set());
  const voice = useVoiceChannel({ deafened, blockedUserIds: blockedPeerIds });
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  // 2026-12-16 連続スイープ 2141 通話 #2: ブロック一覧は参加前に取得し
  // (従来は参加後取得＋60秒ポーリングで最大60秒ブロック相手と P2P が
  // 張られ声・映像が渡った)、参加者変化時にも取り直して即時反映する。
  // 取得失敗時はサーバー側 voice:signal のブロック中継停止が防壁になる。
  const loadBlockedPeerIds = useCallback(async (): Promise<Set<string> | null> => {
    try {
      const res = await Promise.race([
        fetch("/api/me/blocks"),
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 3000)),
      ]);
      if (!res || !res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data) return null;
      const ids = new Set<string>([
        ...(Array.isArray(data.blockedIds) ? data.blockedIds : []),
        ...(Array.isArray(data.blockedByIds) ? data.blockedByIds : []),
      ]);
      setBlockedPeerIds((prev) =>
        prev.size === ids.size && [...ids].every((id) => prev.has(id)) ? prev : ids
      );
      return ids;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    if (!meId || !voice.joined) return;
    void loadBlockedPeerIds();
    const timer = window.setInterval(() => void loadBlockedPeerIds(), 60_000);
    return () => { window.clearInterval(timer); };
  }, [meId, voice.joined, loadBlockedPeerIds]);
  // 2141 通話 #2: 新しい参加者が現れたらブロック一覧を取り直す
  // (参加直後にブロックした相手との PC を即閉じるため。5秒スロットル)。
  const peerIdsKey = voice.peers.map((peer) => peer.userId).sort().join(",");
  const lastBlockedLoadAtRef = useRef(0);
  useEffect(() => {
    if (!meId || !voice.joined || !peerIdsKey) return;
    const now = Date.now();
    if (now - lastBlockedLoadAtRef.current < 5000) return;
    lastBlockedLoadAtRef.current = now;
    void loadBlockedPeerIds();
  }, [meId, voice.joined, peerIdsKey, loadBlockedPeerIds]);
  const [target, setTarget] = useState<VoiceCallTarget | null>(null);
  const targetRef = useRef<VoiceCallTarget | null>(null);
  // 2026-12-10 連続スイープ 1341 通話 #12: 参加処理中の参加先。
  // voice.joining は state のため反映が遅れることがあるので、参加処理の
  // 実行中はここに同期的に先を記録しておく (join() の二重参加ガード用)。
  const pendingJoinRef = useRef<string | null>(null);
  // 2026-12-13 連続スイープ 2141 #11: 参加verdict待ち中の参加先と引数。
  // targetRef／lastJoinRef は参加成功後にしか入らないため、verdict待ち中に
  // 切断→再接続すると voice:join が再送されず、5秒フォールバックで
  // 「参加中」ゾンビ (サーバー部屋にいないのにマイクだけ生きる) になった。
  // 参加開始時に記録し、再接続再送の対象に含める。
  const pendingJoinTargetRef = useRef<{
    target: VoiceCallTarget;
    args: { userId: string; name: string; video: boolean; extras?: { displayName?: string; avatarUrl?: string } };
  } | null>(null);
  // D5: toggleDeafen・再接続時の再送から最新のデフン状態を読むための ref。
  const deafenedRef = useRef(false);
  // D5: 通話の経過時間。参加した瞬間を起点に1秒刻みで進める。
  const [callElapsedSec, setCallElapsedSec] = useState(0);
  const joinedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (!voice.joined) {
      joinedAtRef.current = null;
      setCallElapsedSec(0);
      return;
    }
    if (joinedAtRef.current === null) joinedAtRef.current = Date.now();
    const t = window.setInterval(() => {
      setCallElapsedSec(Math.floor((Date.now() - (joinedAtRef.current ?? Date.now())) / 1000));
    }, 1000);
    return () => window.clearInterval(t);
  }, [voice.joined]);
  // #3: 再接続時に voice:join を再送するための直近の参加引数。
  const lastJoinRef = useRef<{
    userId: string;
    name: string;
    video: boolean;
    extras?: { displayName?: string; avatarUrl?: string };
  } | null>(null);
  // #8: DM通話中かどうか。GlobalCallManager が app:dm-call-state で知らせる。
  const [dmCallActive, setDmCallActive] = useState(false);
  // 2026-11-22 1341 #1: join() のクロージャから最新の DM通話状態を読むための ref。
  // state だけだと join の useCallback が古い値を掴み、DM通話中の参加を弾けない。
  const dmCallActiveRef = useRef(false);
  useEffect(() => { dmCallActiveRef.current = dmCallActive; }, [dmCallActive]);
  // ミュート解除復元用: 「スピーカーをミュート」を押した時点でマイクがONだったかを覚えておく
  const micWasOnBeforeDeafenRef = useRef(false);
  // C-P1-4: 直近の自分のスピーカー状態（stage:speakers 受信時の変化検出用）。
  const prevSpeakerRef = useRef<boolean | null>(null);
  const voiceRef = useRef(voice);
  useEffect(() => { voiceRef.current = voice; });

  // #3: ソケット再接続時に参加中のボイスチャンネルへ voice:join を再送する。
  // ソケットオブジェクトは再接続でも同一のため、useVoiceChannel の
  // リスナー (voice:state 等) は残っている。サーバー側の voiceRooms
  // メンバーシップだけが切断時に消えるため、join の再送だけで復帰できる。
  // 参加中でなければ送らない。video/audio は現在の状態を送る
  // (参加後にカメラを付けた場合でもサーバー側の表示が戻らないようにする)。
  // screenSharing も現在の状態を送る (送らないとサーバー側が false で
  // 上書きし、共有中の画面が他参加者の小さいカメラ枠に押し込まれる)。
  // #15 (2026-11-21 2141) 以降、サーバーは join の video/screenSharing/deafened
  // を無視して全て false で初期化するため、上のフラグは表示上の名残。
  // 実際の状態は join 再送の直後に toggle で送り直す (下記)。
  useEffect(() => {
    const s = getSocket();
    const onConnect = () => {
      // 2026-12-13 連続スイープ 2141 #11: verdict待ち中の参加も再送対象に
      // 含める (参加処理中は pending 側を優先する。チャンネル移動時は
      // targetRef が旧チャンネルのまま残るため)。
      const pending = pendingJoinTargetRef.current;
      const t = pending?.target ?? targetRef.current;
      const v = voiceRef.current;
      const args = pending?.args ?? lastJoinRef.current;
      if (!t || !v.joined || !args) return;
      s.emit("voice:join", {
        channelId: t.channelId,
        userId: args.userId,
        name: args.name,
        video: v.videoEnabled,
        // 2026-11-27 1341 #12 (D班): PTT 中は audioEnabled が true のまま
        // トラックだけ OFF のため、そのまま送るとサーバーにマイク ON と
        // 保存される。初回参加 (useVoiceChannel.ts initialAudio) と同じ式にする。
        audio: v.pttEnabled ? false : v.audioEnabled,
        screenSharing: v.screenSharing,
        // D5: 再接続時もデフン状態を引き継ぐ。
        deafened: deafenedRef.current,
        displayName: args.extras?.displayName,
        avatarUrl: args.extras?.avatarUrl,
      });
      // #15 フォローアップ (2026-11-21 2141): サーバーは join 時の申告フラグを
      // 無視して全て false で初期化するため、現在の状態を toggle で送り直す。
      // 2026-12-13 連続スイープ 0541 #16: join 直後に送るとサーバーの
      // 部屋挿入 (DB処理) 前で捨てられていた。自分の socketId を含む
      // voice:state (=join完了) を受けてから送り、3秒来なければ
      // フォールバックで送る。ミュート状態も含める。
      let resent = false;
      const resendState = () => {
        if (resent) return;
        resent = true;
        s.off("voice:state", onJoinConfirmed);
        window.clearTimeout(fallbackTimer);
        const cur = voiceRef.current;
        const effectiveChannelId = pendingJoinTargetRef.current?.target.channelId ?? targetRef.current?.channelId;
        if (!cur.joined || effectiveChannelId !== t.channelId) return;
        if (cur.videoEnabled) s.emit("voice:toggle-video", { channelId: t.channelId, video: true });
        if (cur.screenSharing) s.emit("voice:toggle-screenshare", { channelId: t.channelId, screenSharing: true });
        if (deafenedRef.current) s.emit("voice:toggle-deafen", { channelId: t.channelId, deafened: true });
        s.emit("voice:toggle-audio", {
          channelId: t.channelId,
          audio: cur.audioEnabled && !cur.pttEnabled && !deafenedRef.current && !cur.stageAudience,
        });
      };
      const onJoinConfirmed = ({ channelId: cid, participants }: any) => {
        if (cid !== t.channelId) return;
        if (Array.isArray(participants) && participants.some((p: any) => p?.socketId === s.id)) resendState();
      };
      const fallbackTimer = window.setTimeout(resendState, 3000);
      s.on("voice:state", onJoinConfirmed);
    };
    s.on("connect", onConnect);
    return () => {
      s.off("connect", onConnect);
    };
  }, []);

  // #8: DM通話の開始・終了を GlobalCallManager から受け取る。
  useEffect(() => {
    const onDmCallState = (e: Event) => {
      const active = !!(e as CustomEvent<{ active?: boolean }>).detail?.active;
      // 2026-12-13 連続スイープ 2141 #10: ref も同期的に更新する
      // (effect 経由だと fetch 直後の再確認に間に合わないことがある)。
      dmCallActiveRef.current = active;
      setDmCallActive(active);
    };
    window.addEventListener("app:dm-call-state", onDmCallState);
    return () => window.removeEventListener("app:dm-call-state", onDmCallState);
  }, []);

  // Discord風アクティビティ表示: ボイス参加中は汎用表記で公開する。
  // 2026-12-16 連続スイープ 2141 通話 #3: チャンネル名・グループ名を
  // 載せると非公開チャンネル名が非メンバーにも配信されていた。
  useEffect(() => {
    if (voice.joined && target) {
      setActivitySource("voice", {
        type: "voice",
        label: target.serverId ? "ボイスチャンネル" : "グループ通話",
      });
    } else if (dmCallActive) {
      setActivitySource("voice", { type: "voice", label: "DM通話" });
    } else {
      setActivitySource("voice", null);
    }
    return () => setActivitySource("voice", null);
  }, [voice.joined, target, dmCallActive]);

  // C-P1-4: ステージの昇格・降格を、チャンネルページにいなくても反映する。
  // StagePanel の強制ミュート effect はチャンネルページにいる場合のみ有効で、
  // 別ページ移動中（ボイスはこの context で継続）のユーザーには届かない。
  // この Provider は (main) レイアウトに常駐するため、ここで stage:speakers
  // （voice:<channelId> ルームへ配信される）を購読する。
  // サーバー側の voiceCanSpeak キャッシュは次の toggle-audio まで更新されない
  // ため、クライアント側で次のように補う：
  //  (1) 降格時：聴衆フラグを立て、マイクが生きていれば即ミュートする。
  //      2026-11-23 1341 #4: toggleAudio() 経由だと PTT 中は早期 return し、
  //      Vキーを押している最中の1回分だけ音が漏れた。forceMuteAudio() は
  //      トラックを直接 off にして voice:toggle-audio (audio:false) を送るため、
  //      PTT 中の降格でも漏れない。
  //  (2) 昇格時：聴衆フラグを外す。PTTでなければ現在のマイク状態で
  //      toggle-audio を再送し、サーバーのキャッシュを更新する
  //      （PTTの場合は次のVキー押下で toggle-audio が送られる）。
  // 根本修正（promote/demote 時にサーバーが voiceRooms の発言可否を更新する）は
  // server.js 側の変更が必要なため、ここでは行わない。
  useEffect(() => {
    if (!meId) return;
    const s = getSocket();
    const onSpeakers = (payload: any) => {
      const v = voiceRef.current;
      const channelId = targetRef.current?.channelId;
      if (!channelId || !v.joined || payload?.channelId !== channelId) return;
      const speakers: string[] = Array.isArray(payload?.speakers) ? payload.speakers : [];
      const amSpeaker = speakers.includes(meId);
      if (prevSpeakerRef.current === amSpeaker) return;
      prevSpeakerRef.current = amSpeaker;
      if (!amSpeaker) {
        v.setStageAudience(true);
        v.forceMuteAudio();
      } else {
        v.setStageAudience(false);
        if (!v.pttEnabled) {
          // 2026-12-15 ボイス班: デフン中・マイク未取得 (聞くだけ) の
          // 昇格で audio:true を送らない (トラックは閉じているのに
          // 相手画面だけマイクON表示になった)。
          const hasLiveMic = !!v.localStream?.getAudioTracks().some((t) => t.readyState === "live");
          getSocket().emit("voice:toggle-audio", { channelId, audio: v.audioEnabled && !deafenedRef.current && hasLiveMic });
        }
      }
    };
    s.on("stage:speakers", onSpeakers);
    return () => {
      s.off("stage:speakers", onSpeakers);
    };
  }, [meId]);

  const join = useCallback(async (
    nextTarget: VoiceCallTarget,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => {
    // 2026-11-22 1341 #1: DM通話中はボイスチャンネルに入れない。両方で
    // getUserMedia が走ってマイクが二重に生き、エコー／混信する。
    // DM通話の応答側は GlobalCallManager が app:voice-leave を送って
    // こちらを抜けてから応答するため、ここは参加要求だけ弾く。
    // 2026-11-26 1341 #11: 従来はトーストだけで正常 return し、GroupCallPanel
    // の参加 effect は失敗時のみ onClose() するため、未参加なのに「通話中」
    // パネルが開いたままになった。throw して呼び出し元に失敗を伝え、
    // GroupCallPanel は onClose() でパネルを閉じる (チャンネル画面・
    // GameVideoCall も catch 済みのため安全)。
    if (dmCallActiveRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "DM通話中です。DM通話を終了してから参加してください", kind: "discord" } }));
      throw new Error("dm-call-active");
    }
    // 参加処理の実行中は二重参加を防ぐため何もしない（対象チャンネルの上書きもしない）。
    // 2026-12-10 連続スイープ 1341 通話 #12: 別チャンネルへの参加処理中に
    // GroupCallPanel を開くと、従来の無言 return ではパネルが閉じず、別
    // チャンネルの参加者がグループ名で表示された。別チャンネルへの参加
    // 処理中は throw し、GroupCallPanel の .catch が onClose() する。
    // 同じチャンネルへの参加処理中 (StrictMode の二重 effect 等) は
    // false を返し、パネルは開いたまま完了を待つ。voice.joining は state
    // のため反映が遅れることがあるので、同期的に立つ pendingJoinRef も見る。
    if (voice.joining || pendingJoinRef.current) {
      if (pendingJoinRef.current && pendingJoinRef.current !== nextTarget.channelId) {
        throw new Error("voice-joining-other");
      }
      return false;
    }
    // チャンネルが変わるのでスピーカー状態の変化検出をリセットする。
    prevSpeakerRef.current = null;
    // 既に別のボイスチャンネルに参加中の場合は、そちらを離脱してから新しいチャンネルに参加する
    if (voice.joined && targetRef.current && targetRef.current.channelId !== nextTarget.channelId) {
      // 2026-12-14 連続スイープ 2141 #11: 移動開始時に target を消す。
      // 従来は参加成功まで旧 target が残り、移動中に届いた旧チャンネルの
      // stage:speakers (聴衆フラグ固定)・member-removed・channel deleted
      // が新参加を壊した。target を消せば各ハンドラは旧イベントを無視する
      // (再接続時の voice:join 再送は pendingJoinTargetRef が担う)。
      targetRef.current = null;
      setTarget(null);
      voice.leave();
    }
    pendingJoinRef.current = nextTarget.channelId;
    // 2026-12-13 連続スイープ 2141 #11: verdict待ち中の切断→再接続でも
    // voice:join を再送できるよう、参加開始時に参加先と引数を記録する。
    pendingJoinTargetRef.current = { target: nextTarget, args: { userId, name, video, extras } };
    // 2026-12-13 1341 #5: ステージ可否を参加前に確定する。StagePanel の
    // effect だけに頼ると、参加処理 (マイク許可待ち) 中に別画面へ移動した
    // 場合に聴衆フラグが立たず、常駐バーから話せてしまう。非ステージ
    // チャンネルは API がエラーを返すため null (不明＝従来どおり) になる。
    const fetchStageAudience = async (): Promise<boolean | null> => {
      if (!nextTarget.serverId) return null;
      try {
        const res = await Promise.race([
          fetch(`/api/servers/${nextTarget.serverId}/channels/${nextTarget.channelId}/stage`),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 3000)),
        ]);
        if (!res || !res.ok) return null;
        const data = await res.json().catch(() => null);
        return typeof data?.isSpeaker === "boolean" ? !data.isSpeaker : null;
      } catch {
        return null;
      }
    };
    try {
      // 2026-12-04 1341 #10: voice.join() が false (別の参加処理が実行中)
      // を返したら対象を書き換えずに帰る。従来は join の前に targetRef／
      // setTarget を書き換えていたため、実際は A に残ったまま表示だけ B
      // になる二重参加が起きた。target の確定は参加成功の後で行う。
      // 2026-12-13 1341 #5: 参加前に確定した聴衆かどうかを join へ渡し、
      // 初期マイク／カメラの時点で閉じる。
      // 2141 通話 #2: 参加前にブロック一覧を確定させる (ブロック相手と
      // PC を張らないため。ステージ判定と並行に取得する)。
      const [initialStageAudience, blockedIds] = await Promise.all([
        fetchStageAudience(),
        loadBlockedPeerIds(),
      ]);
      // 2026-12-13 連続スイープ 2141 #10: ステージ判定 fetch (最大3秒) の
      // 間に DM通話へ応答していたら参加を取りやめる。DM中チェックは
      // 参加冒頭のみで、fetch中の app:voice-leave は世代キャンセルが
      // 効かず、ボイスとDM両マイクが生きてしまった。
      if (dmCallActiveRef.current) {
        throw new Error("dm-call-active");
      }
      if (initialStageAudience !== null) prevSpeakerRef.current = !initialStageAudience;
      const ok = await voice.join(nextTarget.channelId, userId, name, video, {
        ...extras,
        stageAudience: initialStageAudience === true,
        // state 経由だと反映前に peer-joined が来る競合があるため直接渡す。
        blockedUserIds: blockedIds ?? undefined,
      });
      if (!ok) return false;
      targetRef.current = nextTarget;
      setTarget(nextTarget);
      lastJoinRef.current = { userId, name, video, extras };
      // D5: チャンネル移動時もデフン状態を引き継ぐ。voice:join 時点では
      // 常に false で入るため、入室直後に送り直す。
      if (deafenedRef.current) {
        getSocket().emit("voice:toggle-deafen", { channelId: nextTarget.channelId, deafened: true });
      }
      // 2026-12-13 1341 #5: 参加完了時にも常駐側でステージ状態を取得し直す。
      // 参加処理中の昇格／降格は target 未確定で stage:speakers 購読に
      // 届かないため、ここで初期状態を確定させる。取得中に stage:speakers
      // で新しい状態が入っていたら (prevSpeakerRef が変わっていたら)
      // 古い取得結果で上書きしない。
      if (nextTarget.serverId) {
        const prevAtFetchStart = prevSpeakerRef.current;
        void fetchStageAudience().then((audience) => {
          if (audience === null) return;
          if (targetRef.current?.channelId !== nextTarget.channelId) return;
          if (prevSpeakerRef.current !== prevAtFetchStart) return;
          prevSpeakerRef.current = !audience;
          const cur = voiceRef.current;
          cur.setStageAudience(audience);
          if (audience && (cur.audioEnabled || cur.pttActive)) cur.forceMuteAudio();
        });
      }
      return true;
    } catch (e) {
      // 参加に失敗したら対象を戻す（VoiceStatusBar 等に残らないようにする）。
      targetRef.current = null;
      setTarget(null);
      lastJoinRef.current = null;
      // 2026-11-27 2141 #3 [Low]: サーバー拒否（満員・DM通話中・タイムアウト）は
      // onJoinDenied が既に理由付きトーストを出しているため、汎用トーストは
      // 出さない。throw はそのまま伝え、GroupCallPanel は onClose() でパネルを
      // 閉じる（チャンネル画面・GameVideoCall も catch 済みのため安全）。
      if ((e as Error)?.message === "dm-call-active") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "DM通話中です。DM通話を終了してから参加してください", kind: "discord" } }));
      } else if ((e as Error)?.message !== "voice-join-denied") {
        // 2026-12-07 blitz I班 #14(a): マイク／カメラ取得の失敗はエラー種別
        // ごとの文言＋設定案内にする（CallModal と同じ callMediaErrorMessage）。
        const text = isMediaError(e)
          ? callMediaErrorMessage(e)
          : "マイク・カメラへのアクセス、または通信の確立に失敗しました";
        window.dispatchEvent(new CustomEvent("app:toast", {
          detail: { text },
        }));
      }
      throw e;
    } finally {
      // 2026-12-10 連続スイープ 1341 通話 #12: 参加処理の終了 (成功・
      // 失敗・false のいずれでも) で参加先の記録を消す。消さないと次の
      // 参加が別チャンネル扱いで throw され続ける。
      pendingJoinRef.current = null;
      pendingJoinTargetRef.current = null;
    }
  }, [voice, loadBlockedPeerIds]);

  const leave = useCallback(() => {
    // 2026-12-13 1341 #29b: デフン中に退出すると、デフン開始時に
    // toggleAudio で落としたマイク意図が残り、次回参加もミュートのまま
    // だった。デフン前にマイクがONだった場合は意図を復元する
    // (退出後はストリームが無いため toggleAudio は意図だけを戻す)。
    const restoreMicIntent = deafenedRef.current && micWasOnBeforeDeafenRef.current && !voice.audioEnabled;
    voice.leave();
    targetRef.current = null;
    setTarget(null);
    lastJoinRef.current = null;
    prevSpeakerRef.current = null;
    // 切断時にスピーカーミュートをリセットする。再参加しても無音のままにならない。
    setDeafened(false);
    deafenedRef.current = false;
    micWasOnBeforeDeafenRef.current = false;
    if (restoreMicIntent) voice.toggleAudio();
  }, [voice]);

  // 2026-11-22 1341 #1: DM通話の応答・発信時に GlobalCallManager が送る
  // 退出要求。ボイス参加中のまま DM通話に入ると両方のマイクが生きるため、
  // 応答前にこちらを抜ける。DM通話側が終わっても自動で戻らない（戻る場合は
  // ユーザーが改めて参加ボタンを押す）。
  useEffect(() => {
    const onVoiceLeave = () => leave();
    window.addEventListener("app:voice-leave", onVoiceLeave);
    return () => window.removeEventListener("app:voice-leave", onVoiceLeave);
  }, [leave]);

  // 2026-11-29 2141 #15: 5秒フォールバックで参加済み扱いになった後の遅延拒否。
  // useVoiceChannel の onJoinDenied が app:voice-join-denied を送る。
  // join() は既に true を返しているため GroupCallPanel の .catch は発火せず、
  // ここで target を消さないと「通話中」パネルと「参加中」バッジが残る。
  // 5秒以内の拒否は join() が throw して join() の catch が target を消すため、
  // フック側はその場合はイベントを送らない。チャンネルが一致するときだけ抜ける。
  useEffect(() => {
    const onJoinDenied = (e: Event) => {
      const channelId = (e as CustomEvent<{ channelId?: string }>).detail?.channelId;
      if (!channelId || targetRef.current?.channelId !== channelId) return;
      leave();
    };
    window.addEventListener("app:voice-join-denied", onJoinDenied);
    return () => window.removeEventListener("app:voice-join-denied", onJoinDenied);
  }, [leave]);

  // 2026-11-26 1341 #13: ソケット切断の検知・タイムアウト。従来は disconnect
  // リスナーが無く、サーバー再起動・長時間断線でも参加表示のままマイクだけ
  // 生きて相手に届かない無音状態になった。DM通話 (CallModal) と同じ 15 秒の
  // 復帰猶予を置き、その間に再接続すればタイマーを解除する (再接続時の
  // voice:join 再送は上の onConnect effect が行う)。15 秒以内に復帰しなければ
  // leave() で自動退出し、トーストで知らせる。
  const leaveRef = useRef(leave);
  useEffect(() => { leaveRef.current = leave; });
  useEffect(() => {
    const s = getSocket();
    let timer: number | undefined;
    const onDisconnect = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!targetRef.current || !voiceRef.current.joined) return;
        leaveRef.current();
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れたため、ボイスチャンネルから退出しました", kind: "discord" } }));
      }, 15_000);
    };
    const onConnect = () => {
      window.clearTimeout(timer);
    };
    s.on("disconnect", onDisconnect);
    s.on("connect", onConnect);
    return () => {
      window.clearTimeout(timer);
      s.off("disconnect", onDisconnect);
      s.off("connect", onConnect);
    };
  }, []);

  // A1 (2026-11-19): キック／退会されたグループの通話に参加中なら、その場で抜ける。
  // グループ画面を離れた後 (/dm 等) でも VoiceCallContext は生き続けるため、
  // グループ画面側の onMemberRemoved だけでは届かない。ここで leave() しないと
  // マイクと接続が残り、サーバー側で追い出されても画面上は通話中のままになる。
  useEffect(() => {
    const s = getSocket();
    const onMemberRemoved = ({ conversationId }: any) => {
      const cid = `group:${conversationId}`;
      // #11: 移動先グループから参加処理中に外された場合も抜ける
      // (旧グループのイベントは target 消去済みでここに当たらない)。
      if (targetRef.current?.channelId === cid || pendingJoinRef.current === cid) leave();
    };
    s.on("group:member-removed", onMemberRemoved);
    return () => {
      s.off("group:member-removed", onMemberRemoved);
    };
  }, [leave]);

  // 2026-12-16 日次 #21: モデレーターのボイス切断・サーバーミュート。
  // 2026-12-16 連続スイープ 2141 通話 #1: サーバー側状態で強制される
  // (切断は voice:join-denied reason=moderation、ミュートは期限付き)。
  // ここではマイクを閉じて音声方向を recvonly にし、案内を出す。
  // 参加処理中 (target 未確定) の再参加時ミュート通知も拾う。
  useEffect(() => {
    const s = getSocket();
    const onModeration = (payload: any) => {
      if (!payload?.channelId) return;
      if (targetRef.current?.channelId !== payload.channelId && pendingJoinRef.current !== payload.channelId) return;
      if (payload.action === "disconnect") {
        leave();
      } else if (payload.action === "mute") {
        const untilMs = typeof payload.mutedUntil === "string"
          ? Date.parse(payload.mutedUntil)
          : NaN;
        voiceRef.current.applyServerMute(Number.isFinite(untilMs) ? untilMs : Date.now() + 10 * 60_000);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "モデレーターによりミュートされました", kind: "discord" } }));
      } else if (payload.action === "unmute") {
        voiceRef.current.applyServerMute(null);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ミュートが解除されました", kind: "discord" } }));
      }
    };
    s.on("voice:moderation", onModeration);
    return () => {
      s.off("voice:moderation", onModeration);
    };
  }, [leave]);

  // 2026-12-08 日次 #2: 参加中のボイス／ステージチャンネルが削除されたら抜ける。
  // チャンネル DELETE は server:channel-update (action=deleted) を送る。
  // サーバー側の voice:join-denied (channel-deleted) でも抜けるが、常駐の通話
  // バーはこちらで確実に落とす。
  useEffect(() => {
    const s = getSocket();
    const onChannelUpdate = (payload: any) => {
      if (payload?.action !== "deleted") return;
      if (targetRef.current?.channelId === payload?.channelId || pendingJoinRef.current === payload?.channelId) leave();
    };
    s.on("server:channel-update", onChannelUpdate);
    return () => {
      s.off("server:channel-update", onChannelUpdate);
    };
  }, [leave]);

  // 2026-12-07 blitz I班 #9 → 2026-12-10 連続スイープ 1341 通話 #8:
  // デフン中はマイクボタンが無効化され、ラッパーでも弾くため、デフン中の
  // 手動ミュート操作は発生しない。デフン解除時の復帰はデフン開始時に
  // toggleDeafen が記録した値を使う (calls-hunt #9)。toggleDeafen 自身は生の
  // voice.toggleAudio() を呼ぶため、デフン開始時の記録は上書きされない。
  const toggleAudioWrapped = useCallback(() => {
    // 2026-12-10 連続スイープ 1341 通話 #8: デフン中はマイクボタンを
    // 無効化する (各画面に disabled={deafened}) が、キーボードやイベント
    // 経由の呼び出しに備えてここでも弾く。記録はしない: デフン解除時の
    // 復帰はデフン開始時に記録した値を使う (calls-hunt #9)。toggleDeafen
    // 自身は生の voice.toggleAudio() を呼ぶため影響を受けない。
    if (deafenedRef.current) return;
    voice.toggleAudio();
  }, [voice]);

  // Discordの「スピーカーをミュート」相当: 相手の音声再生を止めると同時に、
  // 自分のマイクも自動でミュートする(解除時はミュート前のマイク状態に戻す)。
  // D5: サーバーへも送り、他参加者の画面に赤ヘッドホンを出す。
  const toggleDeafen = useCallback(() => {
    const next = !deafenedRef.current;
    deafenedRef.current = next;
    setDeafened(next);
    if (next) {
      micWasOnBeforeDeafenRef.current = voice.audioEnabled;
      if (voice.audioEnabled) voice.toggleAudio();
    } else if (micWasOnBeforeDeafenRef.current && !voice.audioEnabled && !voice.stageAudience) {
      // 2026-12-14 連続スイープ 1341 #13: デフン中に降格・強制
      // ミュートされた場合は解除でマイクを復活させない。PTT 中に
      // デフン→PTTオフしたケース (audioEnabled=true のまま
      // トラックだけ無効) の復元は useVoiceChannel のデフン解除
      // effect が最新 ref 群で行うため、ここでは何もしない。
      voice.toggleAudio();
    }
    const channelId = targetRef.current?.channelId;
    if (channelId && voice.joined) {
      getSocket().emit("voice:toggle-deafen", { channelId, deafened: next });
    }
  }, [voice]);

  return (
    <VoiceCallContext.Provider
      value={{
        joined: voice.joined,
        joining: voice.joining,
        localStream: voice.localStream,
        localScreenStream: voice.localScreenStream,
        // 2026-12-16 日次 #13: ブロック相手の発言リングを出さない。
        peers: blockedPeerIds.size === 0
          ? voice.peers
          : voice.peers.map((p) => (blockedPeerIds.has(p.userId) ? { ...p, speakingLevel: 0 } : p)),
        blockedPeerIds,
        videoEnabled: voice.videoEnabled,
        audioEnabled: voice.audioEnabled,
        screenSharing: voice.screenSharing,
        deafened,
        callElapsedSec,
        callEvents: voice.callEvents,
        dmCallActive,
        channelId: target?.channelId || null,
        channelName: target?.channelName || null,
        serverId: target?.serverId || null,
        join,
        leave,
        toggleVideo: voice.toggleVideo,
        toggleAudio: toggleAudioWrapped,
        switchAudioInput: voice.switchAudioInput,
        switchVideoInput: voice.switchVideoInput,
        toggleScreenShare: voice.toggleScreenShare,
        shareGameScreen: voice.shareGameScreen,
        toggleDeafen,
        noiseSuppression: voice.noiseSuppression,
        toggleNoiseSuppression: voice.toggleNoiseSuppression,
        pttEnabled: voice.pttEnabled,
        setPttEnabled: voice.setPttEnabled,
        pttActive: voice.pttActive,
        setStageAudience: voice.setStageAudience,
        stageAudience: voice.stageAudience,
        forceMuteAudio: voice.forceMuteAudio,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
}

export function useVoiceCall() {
  const ctx = useContext(VoiceCallContext);
  if (!ctx) throw new Error("useVoiceCall must be used within a VoiceCallProvider");
  return ctx;
}
