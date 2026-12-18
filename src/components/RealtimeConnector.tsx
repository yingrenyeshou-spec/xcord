"use client";
import { useEffect } from "react";
import { getSocket, reconnectSocket } from "@/lib/socket";
import { refreshUnreadSoon } from "@/lib/unreadSync";
import { pushBanner, BANNER_EVENTS } from "@/lib/bannerBus";
import { closeOsNotification, showOsNotification } from "@/lib/osNotify";
import { setDnd, PRESENCE_STATUS_STORAGE_KEY } from "@/lib/dndState";
import { playUiSound } from "@/lib/uiSounds";
import { isFighterScreenActive } from "@/lib/fighterScreenFlag";

// 2026-11-29 連続スイープ 0741 #10: DM相手の「通知を出さない」判定。
// ミュート中か、DM通知レベルが "none" なら true。相手ごとに 5 分キャッシュする。
// 判定に失敗したときは false（従来どおり表示する。fail-open）。
const dmSilencedCache = new Map<string, { silenced: boolean; at: number }>();
async function isDmPartnerSilenced(partnerId: string, userId: string): Promise<boolean> {
  if (!partnerId) return false;
  // 2026-12-13 連続スイープ 1541 #21: キーに自分のIDを含める。相手IDだけだと
  // アカウント切替後も最大5分、前アカウントのミュート判定が残っていた。
  const cacheKey = `${userId}:${partnerId}`;
  const cached = dmSilencedCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.silenced;
  let silenced = false;
  try {
    const [notifyRes, idRes] = await Promise.all([
      fetch(`/api/dm/${partnerId}/notifications`),
      fetch(`/api/users/id/${partnerId}`),
    ]);
    const notifyData = await notifyRes.json().catch(() => ({}));
    if (notifyRes.ok && notifyData?.level === "none") silenced = true;
    if (!silenced && idRes.ok) {
      const idData = await idRes.json().catch(() => ({}));
      const username = typeof idData?.username === "string" ? idData.username : "";
      if (username) {
        const userRes = await fetch(`/api/users/${encodeURIComponent(username)}`);
        const userData = await userRes.json().catch(() => ({}));
        if (userRes.ok && userData?.isMuted) silenced = true;
      }
    }
  } catch {
    // 取得失敗時は表示する（fail-open）。
  }
  dmSilencedCache.set(cacheKey, { silenced, at: Date.now() });
  return silenced;
}

// アプリ全体で1度だけソケット接続を確立、通知を受け取る
// uiMode を渡すと、Xモードで見ている最中にDiscordモード(チャンネル)の
// メッセージを受信した場合でも「どこで・誰から」を明示した画面通知を出す。
export default function RealtimeConnector({
  userId,
  uiMode = "hybrid",
  initialStatus = "online",
  notifyBanner = true,
}: {
  userId: string;
  uiMode?: string;
  hiddenOnlineStatus?: boolean; // 互換のため受け取るが使わない(在席設定はサーバー側がDBを正として管理する)
  initialStatus?: string;
  /** 通知バナーを表示するか（既定ON。DBの User.notifyBanner が正） */
  notifyBanner?: boolean;
}) {
  useEffect(() => {
    const s = getSocket();
    let currentStatus = initialStatus;
    // 2026-11-23 RT-P1-9: idle (退席中) の自動付与。
    // 手動ステータス: 設定画面・ステータスピッカーで最後に選んだもの
    // (初期値は initialStatus)。自動idleは manualStatus === "online" の
    // 時だけ働く。手動で dnd / idle を選んでいる間は自動で変えず、
    // 操作があっても自動で online に戻さない。自動idleからの復帰だけが
    // 操作で online に戻る (autoIdle フラグで区別する)。
    // 自動idleは DB に保存しない (サーバー側は in-memory の userStatus の
    // み。再接続時は socket.data.status＝DBの設定値に戻る)。
    const IDLE_AFTER_MS = 5 * 60 * 1000;
    const IDLE_CHECK_MS = 30 * 1000;
    const LAST_ACTIVITY_KEY = "xcord-last-activity";
    let manualStatus = initialStatus;
    let autoIdle = false;
    let lastActivityAt = Date.now();
    let lastSharedWriteAt = 0;
    // D4: 「取り込み中」をモジュールレベルで共有する（TopBannerCenter が
    // エラー系トーストの DND 抑止に使う）。初期値もここで反映する。
    setDnd(initialStatus === "dnd");

    // 在席設定(非表示/ステータス)はサーバーがDBから読むので、ここでは部屋への参加だけを行う。
    // 以前はレイアウトのSSR時の古い値を接続・フォーカスのたびに送っていて、
    // 「非表示」や「取り込み中」が勝手に元へ戻る原因になっていた。
    const joinRealtimeRooms = () => {
      s.emit("join:user");
      s.emit("join:timeline");
      // 再接続の間に取りこぼした通知・未読を取り直す
      refreshUnreadSoon();
    };

    joinRealtimeRooms();

    // 設定画面・ステータスピッカーで変更した時のみサーバーへ即時通知(APIからも反映されるが二重で確実に)
    const onVisibilityChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ hidden: boolean }>).detail;
      if (typeof detail?.hidden === "boolean") s.emit("presence:visibility", { hidden: detail.hidden });
    };
    const onStatusChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ status: string }>).detail;
      currentStatus = detail?.status || "online";
      // 手動変更: 自動idleの印を消し、手動ステータスとして記録する。
      // (手動で idle / dnd を選んだ後は、操作があっても自動で online に戻さない)
      manualStatus = currentStatus;
      autoIdle = false;
      setDnd(currentStatus === "dnd");
      s.emit("presence:set-status", { status: currentStatus });
    };

    // 2026-11-23 RT-P1-9: 最終操作時刻の記録と自動idleの判定。
    // 他タブと localStorage で最終操作時刻を共有するため、別タブで操作中
    // ならこのタブのタイマーが idle を送らない。書き込みは15秒に1回まで。
    const readSharedActivity = () => {
      try {
        const v = Number(window.localStorage.getItem(LAST_ACTIVITY_KEY) || "0");
        return Number.isFinite(v) ? v : 0;
      } catch {
        return 0;
      }
    };
    const markActivity = () => {
      const now = Date.now();
      lastActivityAt = now;
      if (now - lastSharedWriteAt >= 15_000) {
        lastSharedWriteAt = now;
        try {
          window.localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
        } catch {}
      }
      // 自動idleからの復帰: 手動で online にしていた場合のみ。
      // 手動で idle / dnd にしている場合は戻さない。
      if (autoIdle && manualStatus === "online" && currentStatus === "idle") {
        autoIdle = false;
        currentStatus = "online";
        s.emit("presence:set-status", { status: "online" });
      }
    };
    // mousemove は頻繁に来るため、自動idle中でなければ5秒に1回までにする。
    const onUserActivity = () => {
      if (!autoIdle && Date.now() - lastActivityAt < 5000) return;
      markActivity();
    };
    const onStorageActivity = (e: StorageEvent) => {
      // 2026-11-29 連続スイープ 1541 #40: 別タブで在席ステータスが変わった
      // (VoiceUserPanel.applyStatus が localStorage に書く。storage イベントは
      // 書いたタブ以外にだけ届くため、ここは他タブ専用)。同一タブの
      // presence:status-changed と同じく手動変更として扱い、自動 idle の
      // 印も消す。サーバーへの再送はしない (書いたタブが PATCH＋
      // presence:set-status 済みのため)。
      if (e.key === PRESENCE_STATUS_STORAGE_KEY) {
        const status = e.newValue || "";
        if (status === "online" || status === "idle" || status === "dnd") {
          currentStatus = status;
          manualStatus = status;
          autoIdle = false;
          setDnd(status === "dnd");
        }
        return;
      }
      if (e.key !== LAST_ACTIVITY_KEY) return;
      const v = Number(e.newValue || "0");
      if (Number.isFinite(v) && v > lastActivityAt) lastActivityAt = v;
    };
    // visibilitychange でタブが hidden になっても即 idle にはしない
    // (すぐ戻る場合があるため)。hidden の間は操作イベントが来ないので
    // 下のタイマーで5分後に idle になる。他タブで操作中なら共有タイム
    // スタンプが更新されるため idle にならない。visible 復帰時は操作とみなす。
    const idleTimer = window.setInterval(() => {
      // 手動で dnd / idle にしている間は自動で変えない。
      if (manualStatus === "dnd" || manualStatus === "idle") return;
      if (currentStatus === "idle") return; // 既に idle (復帰は markActivity が行う)
      const last = Math.max(lastActivityAt, readSharedActivity());
      if (Date.now() - last >= IDLE_AFTER_MS) {
        autoIdle = true;
        currentStatus = "idle";
        s.emit("presence:set-status", { status: "idle" });
      }
    }, IDLE_CHECK_MS);

    // いまその通知の行き先を開いていて、画面もアクティブなら、通知は不要(二重に出さない)
    // 2026-12-07 blitz C2 (2341 #2): 比較前に href のクエリ (?...) と
    // ハッシュ (#...) を除去する。従来は pathname と href をそのまま比較
    // していたため、/settings?tab=privacy や ?game=... 付きの行き先では
    // 閲覧中判定が常に false になりバナー・OS通知・効果音が鳴っていた。
    const isViewing = (href?: string) => {
      if (!href || typeof document === "undefined") return false;
      const path = href.split("?")[0].split("#")[0];
      return document.visibilityState === "visible" && document.hasFocus() && window.location.pathname === path;
    };
    // 通知ページを開いている最中は、通知系バナーは出さない（一覧自体が更新されるため）。
    // DM バナーは別画面の話なので出す。
    const onNotificationsPage = () =>
      typeof window !== "undefined" && window.location.pathname.startsWith("/notifications");
    // 「取り込み中」の間は、バナーとデスクトップ通知を出さない(赤バッジと未読は通常どおり更新する)
    const muted = () => currentStatus === "dnd";

    // 2026-11-24 calls-persist N-3: OS 通知は osNotify 経由で参照を保持する。
    // バナー消去（×・タップ・DMページの markRead）時に同じタグの OS 通知も
    // close() する。着信 OS 通知は GlobalCallManager の clearIncoming が閉じる。
    const onBannerDismiss = (e: Event) => {
      const tag = (e as CustomEvent<{ tag?: string }>).detail?.tag;
      if (tag) closeOsNotification(tag);
    };
    window.addEventListener(BANNER_EVENTS.dismiss, onBannerDismiss);
    window.addEventListener("app:toast-dismiss", onBannerDismiss);

    const handler = (n: any) => {
      // 通知が届いたら、赤バッジ(メッセージ・通知・サーバー)を即時に再取得する
      refreshUnreadSoon();
      window.dispatchEvent(new CustomEvent("app:notification", { detail: n }));

      const text = notifText(n);
      const meta = toastMeta(n);
      const tag = toastTag(n);
      const viewing = isViewing(meta.href);

      // 2026-11-28 日次 #5: isMessageLike は OS通知の抑制条件でも使うため、
      // バナー定義より前に置く（バナーと同じく、通知ページ滞在中は
      // メッセージ系以外を出さない）。
      const isMessageLike = ["channel_message", "mention", "dm", "group_message"].includes(n?.type);

      // 2026-11-28 日次 #3: 内部連携だけの通知は OS通知を出さない。
      // 2026-11-28 日次 #5: 通知ページ滞在中は、バナーと同じく
      // メッセージ系以外を OS通知でも出さない（一覧自体が更新されるため）。
      if (!viewing && !muted() && !SILENT_INTERNAL_TYPES.has(n?.type) && !(onNotificationsPage() && !isMessageLike)) {
        const title = n?.contextLabel ? `Xcord — ${n.contextLabel}` : "Xcord";
        showOsNotification(title, text, tag, meta.href);
      }

      // サーバーのメッセージ(メンション)・DM・通知ONにしているユーザーの投稿は、
      // 見ている画面に関わらず上部バナーで表示する(行き先を開いている時と「取り込み中」は除く)。
      // 以前は左下トースト（DiscordToast）に出していたが、ゲーム中など画面下部が
      // 見えにくい場面でも気づけるよう、上部バナー（TopBannerCenter）へ移した。
      // いいね・フォロー等も対象にする（以前はバッジのみでバナー無し）。
      // 同じタグの連続通知はバナー側で1枚にまとめて件数表示する。
      const bannerTypes = [
        "channel_message", "mention", "dm", "post", "group_message", "announcement",
        "like", "reaction", "repost", "follow", "follow_request", "friend_accepted", "comment", "game_hosted",
        // 2026-11-22 2341 #11: グループ招待・管理人任命／解任もバナー対象にする。
        // 2026-11-23 2141 #11: オーナー譲渡もバナー対象にする。
        "group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred",
        // 2026-12-07 blitz J班 #20: グループ通話の開始もバナー対象にする
        // (通知レベル "all" のメンバーにだけサーバーが送る)。
        "group_call_started",
        // 2026-12-10 連続スイープ 1541 #4: 終了通知もバナー対象にする
        // (開始と同じく通知レベル "all" のメンバーにだけサーバーが送る)。
        "group_call_ended",
        // 2026-12-13 連続スイープ 0741 #26: 通報解決・認証審査・
        // 通報による削除・パスワードリセットもバナー／効果音対象に
        // する (文言関数は既にあったが bannerTypes に無く死にコード)。
        "report_resolved", "verification_reviewed", "report_removed", "password_reset",
        // 2026-12-14 連続スイープ 2341 #10: BeReal 投稿もバナー対象。
        // 従来は bannerTypes に無く、通知行・Push は出てもバナー・
        // 効果音だけ出なかった。
        "bdr_post",
      ];
      // UI効果音（C提案）：見ている画面の通知・取り込み中は鳴らさない。
      // バナー対象の通知だけ鳴らす（バナーのON/OFFとは独立した設定）。
      // 2026-11-28 日次 #3: 内部連携だけの通知は効果音も鳴らさない。
      // 2026-12-07 連続スイープ 1541 #5: 通知ページ滞在中はバナー・OS通知と
      // 同じく効果音も出さない (メッセージ系を除く)。一覧自体がライブ更新
      // されるのに新着のたびに音が鳴っていた。
      if (!viewing && !muted() && bannerTypes.includes(n?.type) && !SILENT_INTERNAL_TYPES.has(n?.type) && !(onNotificationsPage() && !isMessageLike)) {
        playUiSound(isMessageLike ? "receive" : "notify");
      }
      // notifyBanner が OFF の時はバナーを出さない（赤バッジ・未読・通知一覧は
      // 通常どおり更新される。OS通知・不在着信バナー・着信バナーは対象外）。
      // 2026-11-28 日次 #3: 内部連携だけの通知はバナーも出さない。
      if (
        notifyBanner !== false &&
        bannerTypes.includes(n?.type) &&
        !viewing &&
        !muted() &&
        !SILENT_INTERNAL_TYPES.has(n?.type) &&
        !(onNotificationsPage() && !isMessageLike)
      ) {
        const { title, text: bannerText } = bannerTitleText(n);
        pushBanner({
          tag,
          kind: isMessageLike ? "message" : "notification",
          title,
          text: bannerText,
          avatarUrl: meta.avatarUrl,
          href: meta.href,
        });
      }
    };

    // 通話ログ(不在着信・応答・終了)の更新をDM一覧/DM画面へ即時反映し、
    // 不在着信は着信側に消えない通知(sticky)として表示する。
    const onCallLog = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:dm-call-log", { detail }));
      refreshUnreadSoon();
      if (detail?.phase === "end" && detail?.status === "missed" && detail?.toId === userId) {
        const href = `/dm/${detail.fromId}`;
        const kind = detail.video ? "ビデオ通話" : "音声通話";
        const text = `${detail.fromName || "だれか"}さんからの不在着信(${kind})`;
        if (!isViewing(href) && !muted()) {
          // 2026-11-29 連続スイープ 0741 #10: 相手をミュートしている、
          // または DM通知を「なし」にしている場合はバナー・OS通知を出さない。
          // バッジ集計側は既に同条件で除外しているため、表示だけ揃える。
          // チェックに失敗したときは従来どおり表示する（fail-open）。
          // 判定は相手ごとに 5 分キャッシュする（不在着信のたびに 3 本の
          // API を叩かないため）。即時反映は DM 画面の不在着信ログで行う。
          void isDmPartnerSilenced(detail.fromId, userId).then((silenced) => {
            if (silenced) return;
            // 2026-12-06 日次 #12: ミュート判定の非同期チェック中に DM を
            // 開いた・取り込み中にした場合は表示しない。チェック前の
            // isViewing/muted では防げないため、表示直前に再チェックする。
            if (isViewing(href) || muted()) return;
            showOsNotification("不在着信", text, `missed-${detail.fromId}`, href);
            pushBanner({
              tag: `missed-${detail.fromId}`,
              kind: "missed-call",
              title: detail.fromName || "だれか",
              text,
              href,
              sticky: true,
            });
          });
        }
      }
    };

    // 2026-12-07 連続スイープ 0541 #7: グループ通話の開始／終了を DM 一覧へ
    // 転送する。サーバーは group:call-started を開始時に各メンバーの
    // user:<id> 部屋へ送る (notifyLevel "mentions" にも届く。通知行は
    // "all" のみに作られるため、このソケット経路だけが mentions への
    // 唯一の到達手段)。終了は group:call-ended (同ラウンド #8 で追加)。
    // DM一覧は app:group-call-started / app:group-call-ended を購読して
    // 通話中バッジを出す／消す。
    const onGroupCallStarted = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:group-call-started", { detail }));
    };
    const onGroupCallEnded = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:group-call-ended", { detail }));
    };

    // 2026-12-11 連続スイープ 1341 #5: DM の編集・削除を DM 一覧へ即時
    // 反映する。dm:edited / dm:deleted を受け取るのは開いている会話画面
    // だけで、一覧は 60 秒ポーリングまで編集前の文言が残っていた。
    // 会話画面側の既存ハンドラはそのまま残し、ここでは window イベント
    // (app:dm-message-changed) へ転送するだけにする。
    const onDmMessageChanged = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:dm-message-changed", { detail }));
    };

    // 2026-12-14 連続スイープ 2141 #24: dm:new は両者の user: 部屋へも
    // 届くようになった (送信者の他端末・DM一覧)。会話画面側の
    // ハンドラはそのままに、ここでは一覧・バッジの再取得だけ行う
    // (refreshUnreadSoon はデバウンス済み)。
    const onDmNew = () => refreshUnreadSoon();

    // 2026-11-26 1341 #4: DM の既読を会話画面へ即時反映する。
    // dm:call-log と同じく window イベントへ転送し、DM画面が自分の送信分の
    // read:true を楽観更新する（30 秒ポーリングを待たない）。
    const onDmRead = (detail: any) => {
      window.dispatchEvent(new CustomEvent("app:dm-read", { detail }));
    };

    // 既読・新着で未読数が変わった(自分の別端末での既読、チャンネルの新着など)
    const onUnreadChanged = () => refreshUnreadSoon();

    // ソケットの JWT が切れるとサーバーが切断し、クライアントは再接続ループに入る。
    // そのままでは着信を含む全てのリアルタイム通知が黙って届かなくなるため、
    // 再接続を止めて再ログインを促す。
    // P0-1: ただし disconnect() したままでは二度と繋がらないキルチェーンになる
    // (ファイターの流れのどこも connect() を呼ばない) ため、再ログイン後に
    // 自動で復帰できる経路を作る: タブへ戻った時・表示状態が変わった時に
    // 再接続を試みる (JWT がまだ期限切れならサーバーが拒否するだけで無害)。
    // 再ログインは別タブでも可 (Cookie はタブ間で共有される)。
    // トークンのリフレッシュ経路はコードベースにない (NextAuth の JWT は
    // ログイン時にしか再発行されない) ため、再ログインによる新しい
    // セッションでの再接続が回復の経路になる。
    let authExpired = false;
    let lastRecoverAttempt = 0;
    // 2026-11-19: 期限切れで切断されたソケットの再接続タイマー。
    // 従来はフォーカス復帰・表示切替の時だけ再試行していたため、タブを
    // 見ている最中に死んだソケットはフォーカスイベントが来ず復帰しなかった
    // (その間は着信・参加者一覧を含む全リアルタイム機能が止まる)。
    // 30秒ごとに試み、再ログイン済みなら復帰する。未ログインならサーバーが
    // 拒否するだけ (無害)。接続が戻れば onConnect で止める。
    let recoverTimer: number | null = null;
    const stopRecoverTimer = () => {
      if (recoverTimer !== null) {
        window.clearInterval(recoverTimer);
        recoverTimer = null;
      }
    };
    const tryRecoverSocket = () => {
      if (!authExpired) return;
      const s2 = getSocket();
      if (s2.connected) { authExpired = false; stopRecoverTimer(); return; }
      const now = Date.now();
      if (now - lastRecoverAttempt < 10000) return; // フォーカス連打での試行は10秒に1回まで
      lastRecoverAttempt = now;
      reconnectSocket();
    };
    const onAuthExpired = () => {
      authExpired = true;
      lastRecoverAttempt = Date.now();
      s.disconnect();
      if (recoverTimer === null) recoverTimer = window.setInterval(tryRecoverSocket, 30_000);
      window.dispatchEvent(
        new CustomEvent("app:toast", {
          detail: { text: "セッションの期限が切れました。再度ログインしてください。", kind: "discord", sticky: true, href: "/login" },
        })
      );
    };

    // 再接続が成功したら期限切れフラグを消す (joinRealtimeRooms が部屋へ再参加する)。
    const onConnect = () => { authExpired = false; stopRecoverTimer(); joinRealtimeRooms(); };

    s.on("connect", onConnect);
    s.on("notification:new", handler);
    s.on("dm:call-log", onCallLog);
    s.on("dm:read", onDmRead);
    s.on("dm:new", onDmNew);
    s.on("dm:edited", onDmMessageChanged);
    s.on("dm:deleted", onDmMessageChanged);
    s.on("unread:changed", onUnreadChanged);
    s.on("auth:expired", onAuthExpired);
    s.on("group:call-started", onGroupCallStarted);
    s.on("group:call-ended", onGroupCallEnded);
    // 2026-12-07 連続スイープ 2141 #6: グループ名・アイコン・人数の変更を
    // DM一覧へ即時反映する。pushGroupUpdated / pushGroupMemberAdded /
    // pushGroupMemberRemoved がメンバー全員の user:<id> 部屋へも送るため、
    // group 部屋に入っていないここでも受け取れる。refreshUnreadSoon() は
    // /api/groups も再取得するため、最大60秒のポーリング待ちがなくなる。
    const onGroupChanged = () => refreshUnreadSoon();
    s.on("group:updated", onGroupChanged);
    s.on("group:member-added", onGroupChanged);
    s.on("group:member-removed", onGroupChanged);
    // N-BGM2: クイックプレイのマッチング成立を、ファイター画面の外でも知らせる。
    // ファイター画面を表示中のときは黙る (画面側が試合開始を処理するため)。
    // バナーは sticky (自動で消えない) で、タップでファイター画面へ行く。
    // 「取り込み中」の間は鳴らさない・出さない (他の通知と同じ扱い)。
    const onFighterStart = () => {
      if (isFighterScreenActive()) return;
      if (muted()) return;
      // 2026-12-13 連続スイープ 1541 #21: バナーOFF設定でも対戦バナーだけ
      // 出ていた。バナーは設定に従い、効果音は独立設定として従来通り鳴らす。
      if (notifyBanner !== false) pushBanner({
        tag: "fighter-match-found",
        kind: "notification",
        title: "スマブラ",
        text: "対戦相手が見つかりました！タップして対戦画面へ。",
        href: "/games#fighter-online",
        sticky: true,
      });
      playUiSound("notify");
    };
    s.on("fighter:start", onFighterStart);
    window.addEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
    window.addEventListener("presence:status-changed", onStatusChanged as EventListener);
    // タブに戻った時は、スリープ中に取りこぼした未読を取り直す。
    // P0-1: JWT期限切れで切断されていた場合は再接続も試みる (再ログイン済みなら復帰する)。
    const onVisible = () => { if (document.visibilityState === "visible") { markActivity(); refreshUnreadSoon(); tryRecoverSocket(); } };
    const onFocus = () => { markActivity(); tryRecoverSocket(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    // 2026-11-23 RT-P1-9: 操作イベントで最終操作時刻を更新する。
    window.addEventListener("mousemove", onUserActivity);
    window.addEventListener("keydown", onUserActivity);
    window.addEventListener("pointerdown", onUserActivity);
    window.addEventListener("wheel", onUserActivity);
    window.addEventListener("touchstart", onUserActivity);
    window.addEventListener("storage", onStorageActivity);

    // 2026-12-12 日次 #4 (通知班): 初回 pointerdown 時の自動許可要求は
    // 廃止した。最初のクリックのタイミングで誤って拒否すると、サイト内
    // から二度と有効化できなかったため。許可要求は設定画面の通知タブ
    // (OS通知 / プッシュ通知) からのみ行う。

    return () => {
      stopRecoverTimer();
      window.clearInterval(idleTimer);
      window.removeEventListener("mousemove", onUserActivity);
      window.removeEventListener("keydown", onUserActivity);
      window.removeEventListener("pointerdown", onUserActivity);
      window.removeEventListener("wheel", onUserActivity);
      window.removeEventListener("touchstart", onUserActivity);
      window.removeEventListener("storage", onStorageActivity);
      s.off("connect", onConnect);
      s.off("notification:new", handler);
      s.off("dm:call-log", onCallLog);
      s.off("dm:read", onDmRead);
      s.off("dm:new", onDmNew);
      s.off("dm:edited", onDmMessageChanged);
      s.off("dm:deleted", onDmMessageChanged);
      s.off("unread:changed", onUnreadChanged);
      s.off("auth:expired", onAuthExpired);
      s.off("group:call-started", onGroupCallStarted);
      s.off("group:call-ended", onGroupCallEnded);
      s.off("group:updated", onGroupChanged);
      s.off("group:member-added", onGroupChanged);
      s.off("group:member-removed", onGroupChanged);
      s.off("fighter:start", onFighterStart);
      window.removeEventListener("presence:visibility-changed", onVisibilityChanged as EventListener);
      window.removeEventListener("presence:status-changed", onStatusChanged as EventListener);
      window.removeEventListener(BANNER_EVENTS.dismiss, onBannerDismiss);
      window.removeEventListener("app:toast-dismiss", onBannerDismiss);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [userId, uiMode, initialStatus, notifyBanner]);

  return null;
}

// 同じ会話からの通知を1枚のバナーにまとめるためのキー
function toastTag(n: any): string {
  switch (n?.type) {
    case "dm":
      return `dm-${n.from}`;
    case "group_message":
      return `grp-${n.entityId}`;
    case "channel_message":
    case "mention":
      return `ch-${n.entityId}`;
    default:
      return `${n?.type || "n"}-${n?.entityId || n?.actorId || ""}`;
  }
}

// 2026-11-28 日次 #3: 内部連携だけの通知は OS通知・バナー・効果音を出さない。
// dm_request_accepted は DM画面の dmRequest 再取得トリガー専用で、受信者に
// 見せる通知ではない。app:notification への転送だけ残し、画面側で拾う。
// 2026-12-06 連続スイープ 0741 #6: friend_request も同じく、フレンド画面の
// 一覧再取得トリガー専用 (申請作成時に受信者へ送る)。DB の Notification 行は
// 作らないため、通知一覧・バッジには出ない。
// 2026-12-12 連続スイープ 1541 #4: dm_request_cancelled も同じく
// DM画面の再取得トリガー専用のため追加 (Web Push 側と集合を揃える)。
const SILENT_INTERNAL_TYPES = new Set(["dm_request_accepted", "dm_request_cancelled", "friend_request", "dm_request"]);

// バナー(トースト)をクリックした時の遷移先と、表示するアバター画像を組み立てる。
// /notifications 一覧の linkFor と同じルールに合わせている。
function toastMeta(n: any): { avatarUrl?: string | null; href: string } {
  switch (n?.type) {
    case "dm":
      return { avatarUrl: n.message?.sender?.avatarUrl, href: n.from ? `/dm/${n.from}` : "/dm" };
    case "post":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "announcement":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "mention":
      // 2026-12-09 連続スイープ 0741 #1: linkFor と同じく、messageId
      // があるチャンネルメンションは該当メッセージへ ?message= で直行。
      // 無い古い行・投稿メンションは従来どおり。
      if (n.serverId && n.entityId)
        return {
          avatarUrl: n.actor?.avatarUrl,
          href: n.messageId
            ? `/servers/${n.serverId}/channels/${n.entityId}?message=${n.messageId}`
            : `/servers/${n.serverId}/channels/${n.entityId}`,
        };
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "channel_message":
      // 2026-12-09 連続スイープ 1541 #1: mention 分岐と同じく、
      // messageId がある平文メッセージは該当メッセージへ ?message= で直行。
      return {
        avatarUrl: n.actor?.avatarUrl,
        href:
          n.serverId && n.entityId
            ? n.messageId
              ? `/servers/${n.serverId}/channels/${n.entityId}?message=${n.messageId}`
              : `/servers/${n.serverId}/channels/${n.entityId}`
            : "/home",
      };
    case "group_message":
      // 2026-12-16 日次 #9: メンションは該当メッセージへ直行する。
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? (n.messageId ? `/groups/${n.entityId}?message=${n.messageId}` : `/groups/${n.entityId}`) : "/home" };
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の行き先はグループ画面。
    // 2026-12-13 日次 低優先a: 下の group_call_ended と束ねられ
    // 通知一覧へ飛んでいた (一覧 linkFor・Web Push はグループ画面で
    // 不整合)。グループ画面に統一する。
    case "group_invite":
    case "group_admin_promoted":
    case "group_admin_demoted":
    case "group_owner_transferred":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/groups/${n.entityId}` : "/home" };
    // 2026-12-07 blitz J班 #20: グループ通話の開始通知もグループ画面へ。
    // 2026-12-10 連続スイープ 1541 #4: 終了通知のタップ先は通知一覧。
    // 終わった通話への参加誘導 (グループ画面) にはしない。
    case "group_call_ended":
      return { avatarUrl: n.actor?.avatarUrl, href: "/notifications" };
    case "group_call_started":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/groups/${n.entityId}` : "/home" };
    case "like":
    case "reaction":
    case "repost":
      return { avatarUrl: n.actor?.avatarUrl, href: n.entityId ? `/post/${n.entityId}` : "/home" };
    case "comment":
      // 2026-12-10 連続スイープ 2341 #5: 返信通知は親スレッドへ。
      // entityId は返信自身の投稿IDのため、親を開いていても閲覧中判定
      // (isViewing) が外れてバナー・OS通知・効果音が鳴っていた。
      // parentId が無い古いペイロードは従来どおり返信自身へ。
      return {
        avatarUrl: n.actor?.avatarUrl,
        href: n.parentId ? `/post/${n.parentId}` : n.entityId ? `/post/${n.entityId}` : "/home",
      };
    case "follow":
      return { avatarUrl: n.actor?.avatarUrl, href: n.actor?.username ? `/profile/${n.actor.username}` : "/home" };
    case "follow_request":
      // 2026-11-28 日次 #6: フォロー申請の行き先は設定のプライバシータブ
      // （申請一覧）。linkFor と同じ /settings?tab=privacy にする。
      return { avatarUrl: n.actor?.avatarUrl, href: "/settings?tab=privacy" };
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知は
    // 承認者のプロフィールへ（通知一覧の linkFor と同じ行き先）。
    case "friend_accepted":
      return { avatarUrl: n.actor?.avatarUrl, href: n.actor?.username ? `/profile/${n.actor.username}` : "/friends" };
    // 2026-11-28 日次 #4: 通報解決に詳細ページは無い。OS通知をタップした
    // 場合は通知一覧（プレビュー文面がある場所）へ行く（/home にはしない）。
    case "report_resolved":
      return { avatarUrl: n.actor?.avatarUrl, href: "/notifications" };
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・
    // パスワードリセットも通知一覧へ (report_resolved と同じ)。
    case "verification_reviewed":
    case "report_removed":
    case "password_reset":
      return { avatarUrl: n.actor?.avatarUrl, href: "/notifications" };
    // 2026-12-14 連続スイープ 2341 #10: BeReal 投稿の行き先は
    // 通知一覧・Web Push と同じ /log?tab=bdr。
    case "bdr_post":
      return { avatarUrl: n.actor?.avatarUrl, href: "/log?tab=bdr" };
    // 伝言ゲームの開催通知: チャンネルを開いてゲームパネルを直接開く
    // (?game= 付き。チャンネルページ側で読んで自動オープンする)。
    case "game_hosted":
      return {
        avatarUrl: n.actor?.avatarUrl,
        href: n.serverId && n.channelId && n.entityId
          ? `/servers/${n.serverId}/channels/${n.channelId}?game=${n.entityId}`
          : "/home",
      };
    default:
      return { href: "/home" };
  }
}

// 上部バナー用の見出し＋本文。notifText は OS 通知用の短文のままにし、
// バナーでは「誰が・何をしたか」が分かるよう相手の名前を入れる。
// DM は送信者名を見出しに、メッセージ冒頭（最大 100 文字）を本文にする。
// プレビュー非表示の設定はサイトに存在しないため、冒頭だけ出す方針。
function bannerTitleText(n: any): { title: string; text: string } {
  const who = n.actor?.displayName || n.actor?.username || "";
  switch (n?.type) {
    case "dm": {
      const sender = n.message?.sender?.displayName || who || "だれか";
      // 2026-12-13 連続スイープ 1541 #1: 消える/スクショ防止は定型文のみ。
      if (n.hidePreview) return { title: sender, text: "DM が届きました" };
      const body = n.message?.content?.slice(0, 100) || "";
      return { title: sender, text: body ? `DM: ${body}` : "DM が届きました" };
    }
    case "like":
      return { title: who || "だれか", text: "あなたの投稿にいいねしました" };
    case "reaction":
      return { title: who || "だれか", text: "あなたの投稿にリアクションしました" };
    case "repost":
      // 2026-11-22 0741 #15: 引用は「リポストしました」と誤表示されていた。
      return { title: who || "だれか", text: n?.isQuote ? "あなたの投稿を引用しました" : "あなたの投稿をリポストしました" };
    case "follow":
      return { title: who || "だれか", text: "あなたをフォローしました" };
    case "follow_request":
      return { title: who || "だれか", text: "フォロー申請が届きました" };
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知のバナー文言。
    case "friend_accepted":
      return { title: who || "だれか", text: "あなたのフレンド申請を承認しました" };
    case "comment": {
      const body = n.preview ? `: ${n.preview}` : "";
      return { title: who || "だれか", text: `あなたの投稿に返信しました${body}` };
    }
    case "game_hosted": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      const ch = n.preview ? ` (${n.preview})` : "";
      return { title: who || "だれか", text: `${where}伝言ゲームが始まりました${ch} — 参加するにはタップ` };
    }
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任のバナー文言。
    case "group_invite": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループに招待されました — 開くにはタップ` };
    }
    case "group_admin_promoted": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループの管理人に任命されました` };
    }
    case "group_admin_demoted": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループの管理人を解任されました` };
    }
    // 2026-11-23 2141 #11: オーナー譲渡のバナー文言。
    case "group_owner_transferred": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループのオーナーになりました` };
    }
    // 2026-12-07 blitz J班 #20: グループ通話の開始バナー (タップでグループ画面へ。
    // 開けば既存の group:call-state 購読で通話中バナー＋参加ボタンが出る)。
    // 2026-12-10 連続スイープ 1541 #4: 終了バナーは参加誘導なし。
    case "group_call_ended": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループ通話が終了しました` };
    }
    case "group_call_started": {
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return { title: who || "だれか", text: `${where}グループ通話が始まりました — 参加するにはタップ` };
    }
    // 2026-11-26 日次 #7: 通報解決のバナー文言。
    case "report_resolved":
      return { title: who || "Xcord", text: n.preview || "あなたの通報に対応しました" };
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・
    // パスワードリセットのバナー文言 (preview が文面そのもの)。
    case "verification_reviewed":
      return { title: who || "Xcord", text: n.preview || "認証バッジの申請が審査されました" };
    case "report_removed":
      return { title: who || "Xcord", text: n.preview || "あなたの投稿が通報への対応で削除されました" };
    case "password_reset":
      return { title: who || "Xcord", text: n.preview || "パスワードがリセットされました" };
    // 2026-12-14 連続スイープ 2341 #10: BeReal 投稿のバナー文言。
    case "bdr_post":
      return { title: who || "だれか", text: "今日のBeRealを投稿しました — 見るにはタップ" };
    default:
      return { title: who || "Xcord", text: notifText(n) };
  }
}

function notifText(n: any) {
  switch (n?.type) {
    case "like":
      return "投稿にいいねがつきました";
    case "reaction":
      return "投稿にリアクションがつきました";
    case "repost":
      // 2026-11-22 0741 #15: 引用は「リツイート」と誤表示されていた。
      return n?.isQuote ? "投稿が引用されました" : "投稿がリツイートされました";
    case "follow":
      return "新しいフォロワーがいます";
    case "follow_request":
      return "フォロー申請が届きました";
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知の OS 通知文言。
    case "friend_accepted": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      return `${who}さんがあなたのフレンド申請を承認しました`;
    }
    // 2026-12-07 連続スイープ 1541 #4: 返信の OS 通知文言。従来は case が
    // 無く default の「新しい通知」に落ちていた。バナー側 (bannerTitleText
    // の comment case) と同形で、誰が何と返したか出す。
    case "comment": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const body = n.preview ? `: ${n.preview}` : "";
      return `${who}さんがあなたの投稿に返信しました${body}`;
    }
    case "announcement":
      return n.preview ? `管理アカウントからお知らせ: ${n.preview}` : "管理アカウントからお知らせが届きました";
    case "mention": {
      if (n.contextLabel || n.actor) {
        const who = n.actor?.displayName || n.actor?.username || "だれか";
        const where = n.contextLabel || "サーバー";
        const body = n.preview ? `: ${n.preview}` : "";
        return `【${where}】${who}さんがあなたにメンションしました${body}`;
      }
      return "メンションされました";
    }
    case "dm": {
      const who = n.message?.sender?.displayName || "";
      // 2026-12-13 連続スイープ 1541 #1: OS通知センターに期限後も残るため定型文のみ。
      if (n.hidePreview) return who ? `${who}さんからDMが届きました` : "DMが届きました";
      const body = n.message?.content?.slice(0, 50) || "";
      return who ? `${who}さんからDM: ${body}` : `DM: ${body}`;
    }
    case "post": {
      const who = n.actor?.displayName || n.actor?.username || "フォロー中のユーザー";
      const body = n.preview ? `: ${n.preview}` : "";
      return `${who}さんが投稿しました${body}`;
    }
    case "channel_message": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel || "Discordチャンネル";
      const body = n.preview ? `: ${n.preview}` : "";
      return `【${where}】${who}さんから新着メッセージ${body}`;
    }
    case "group_message": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel || "グループ";
      const body = n.preview ? `: ${n.preview}` : "";
      return `【${where}】${who}さんから新着メッセージ${body}`;
    }
    case "game_hosted": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      const ch = n.preview ? ` ${n.preview}` : "";
      return `${where}${who}さんが伝言ゲームを始めました${ch}`;
    }
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の OS 通知文言。
    case "group_invite": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんがあなたをグループに招待しました`;
    }
    case "group_admin_promoted": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんがあなたをグループの管理人に任命しました`;
    }
    case "group_admin_demoted": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんがあなたのグループ管理人を解任しました`;
    }
    // 2026-11-23 2141 #11: オーナー譲渡の OS 通知文言。
    case "group_owner_transferred": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんがグループのオーナー権限をあなたに譲渡しました`;
    }
    // 2026-12-07 blitz J班 #20: グループ通話の開始の OS 通知文言。
    // 2026-12-10 連続スイープ 1541 #4: 終了の OS 通知文言。
    case "group_call_ended": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんが開始したグループ通話が終了しました`;
    }
    case "group_call_started": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      const where = n.contextLabel ? `【${n.contextLabel}】` : "";
      return `${where}${who}さんがグループ通話を開始しました`;
    }
    // 2026-11-26 日次 #7: 通報解決の OS 通知文言。
    case "report_resolved":
      return n.preview || "あなたの通報に対応しました";
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・
    // パスワードリセットの OS 通知文言。
    case "verification_reviewed":
      return n.preview || "認証バッジの申請が審査されました";
    case "report_removed":
      return n.preview || "あなたの投稿が通報への対応で削除されました";
    case "password_reset":
      return n.preview || "パスワードがリセットされました";
    // 2026-12-14 連続スイープ 2341 #10: BeReal 投稿の OS 通知文言。
    case "bdr_post": {
      const who = n.actor?.displayName || n.actor?.username || "だれか";
      return `${who}さんが今日のBeRealを投稿しました`;
    }
    default:
      return "新しい通知";
  }
}
