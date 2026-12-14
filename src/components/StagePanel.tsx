"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Crown, Hand, Megaphone, Mic, MicOff, X } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import Avatar from "@/components/Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type StageUser = {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
};

type StageState = {
  channelId: string;
  speakers: (StageUser & {
    promotedById: string | null;
    createdAt: string | null;
    implicit: boolean;
    role: "owner" | "moderator" | "speaker";
  })[];
  raisedHands: (StageUser & { raisedAt: string })[];
  isSpeaker: boolean;
  isModerator: boolean;
  isOwner: boolean;
  handRaised: boolean;
};

function displayNameOf(u: StageUser) {
  return u.displayName || u.username || "ユーザー";
}

/** ステージチャンネルのパネル。スピーカー一覧＋挙手＋昇格／降格。
 * VoiceChannelPanel の中に置き、channel.type === "stage" のときだけ表示する。 */
export default function StagePanel({
  channelId,
  serverId,
  meId,
}: {
  channelId: string;
  serverId: string;
  meId: string;
}) {
  const url = `/api/servers/${serverId}/channels/${channelId}/stage`;
  const { data: state, mutate } = useSWR<StageState>(url, fetcher, { refreshInterval: 30000 });
  const { joined, channelId: activeChannelId, audioEnabled, setStageAudience, forceMuteAudio, pttActive } = useVoiceCall();
  const [busy, setBusy] = useState(false);

  const isThisChannel = joined && activeChannelId === channelId;
  // 取得失敗時（403/500）は state が {error} になる。isSpeaker 等を
  // 既定値のまま使うと聴衆扱いで強制ミュートされてしまうため、error
  // がある場合は以下の effect 群・表示で失敗扱いにする。
  const stageError = (state as unknown as { error?: unknown } | undefined)?.error
    ? String((state as unknown as { error: unknown }).error)
    : null;
  const isSpeaker = !stageError && (state?.isSpeaker ?? false);
  const isModerator = !stageError && (state?.isModerator ?? false);
  const speakers = stageError ? [] : (state?.speakers ?? []);
  const raisedHands = stageError ? [] : (state?.raisedHands ?? []);
  const mySpeakerRow = speakers.find((s) => s.id === meId);

  // スピーカー変更をソケットで受け取って即更新する。
  useEffect(() => {
    const socket = getSocket();
    const onSpeakers = (payload: any) => {
      if (payload?.channelId === channelId) void mutate();
    };
    socket.on("stage:speakers", onSpeakers);
    return () => {
      socket.off("stage:speakers", onSpeakers);
    };
  }, [channelId, mutate]);

  // 聴衆はマイクを使えない。参加中にミュートを外しても直ちにミュートへ戻す。
  // サーバー側の voice:join はチャンネル種別を見ないため、クライアント側のゲート。
  // 2026-11-23 1341 #4: toggleAudio() だと PTT 中は早期 return して Vキー
  // 押下中の降格で音が漏れるため、forceMuteAudio() (トラック直接 off＋
  // voice:toggle-audio audio:false) を使う。pttActive も見る (PTT 中は
  // audioEnabled=false でも Vキーでトラックが開いているため)。
  useEffect(() => {
    if (!state || stageError) return;
    if (isThisChannel && !isSpeaker && (audioEnabled || pttActive)) forceMuteAudio();
  }, [state, stageError, isThisChannel, isSpeaker, audioEnabled, pttActive, forceMuteAudio]);

  // 聴衆かどうかをボイスフックへ伝える。PTT のキー操作はこのフラグを見て
  // 聴衆の発言を止める（toggleAudio は PTT 中 return するため、この同期がないと
  // V キーで抜けられてしまう）。
  // 2026-12-14 連続スイープ 2141 #10: state 未読込時は聴衆扱い
  // しない。従来は未読込でも isSpeaker=false で聴衆化し、SWR 遅延中に
  // カメラONで参加したスピーカーのカメラ／共有を殺して復帰しなかった
  // (強制ミュート側は未読込除外で非対称だった)。取得失敗時も同様に
  // 直前値を保持する。
  // 2026-12-12 連続スイープ 2141 通話 #1: クリーンアップでフラグを false に
  // 戻さない。戻すと別画面へ移動しただけで聴衆フラグが消え、常駐バーの
  // マイクボタンで聴衆が話せてしまう。フラグは参加中保持し、退出時
  // (useVoiceChannel の cleanup) と次回参加開始時 (joinInner) に落とす。
  // 昇格／降格はこの effect の再実行と VoiceCallContext の stage:speakers
  // 購読が反映する。取得失敗へ遷移した場合は直前の値を保持する（安全側）。
  useEffect(() => {
    if (!state || !isThisChannel || stageError) return;
    setStageAudience(!isSpeaker);
  }, [state, isThisChannel, isSpeaker, stageError, setStageAudience]);

  const call = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch(`${url}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(
          new CustomEvent("app:toast", {
            detail: { text: (data as any)?.error || "操作に失敗しました。", kind: "discord" },
          }),
        );
        return;
      }
      const next = (await res.json().catch(() => null)) as StageState | null;
      if (next) void mutate(next, false);
      else void mutate();
    } catch {
      // 2026-12-13 連続スイープ 2141 #52: fetch の reject を無言にしない。
      window.dispatchEvent(
        new CustomEvent("app:toast", {
          detail: { text: "操作に失敗しました。", kind: "discord" },
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 rounded-lg border border-app bg-secondary p-3">
      <div className="flex items-center gap-2 font-bold text-sm">
        <Megaphone size={16} className="shrink-0" />
        ステージ
        <span className="text-muted font-normal text-xs">聴衆は聞くだけ・スピーカーだけが話せます</span>
      </div>

      <div className="mt-3">
        <div className="text-xs text-muted uppercase mb-1">スピーカー — {speakers.length}人</div>
        {stageError ? (
          <div className="text-sm text-red-400">
            ステージ情報の読み込みに失敗しました
            <button className="underline ml-2" onClick={() => void mutate()}>再読み込み</button>
          </div>
        ) : (
          speakers.length === 0 && <div className="text-sm text-muted">まだスピーカーがいません</div>
        )}
        <ul className="space-y-1.5">
          {speakers.map((s) => (
            <li key={s.id} className="flex items-center gap-2 text-sm">
              <Avatar src={s.avatarUrl} name={displayNameOf(s)} size={28} />
              <span className="font-medium truncate">{displayNameOf(s)}</span>
              {s.id === meId && <span className="text-xs text-muted">(あなた)</span>}
              {s.implicit && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-tertiary text-muted shrink-0 flex items-center gap-0.5">
                  {s.role === "owner" && <Crown size={10} />}
                  {s.role === "owner" ? "オーナー" : "モデレーター"}
                </span>
              )}
              {!s.implicit && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-tertiary text-muted shrink-0">昇格</span>
              )}
              <span className="ml-auto flex items-center gap-1 shrink-0">
                <Mic size={13} className="text-emerald-400" />
                {isModerator && !s.implicit && s.id !== meId && (
                  <button
                    onClick={() => void call("demote", { userId: s.id })}
                    disabled={busy}
                    className="p-1 rounded hover:bg-tertiary text-muted hover:text-primary disabled:opacity-50"
                    title="スピーカーから降ろす"
                    aria-label={`${displayNameOf(s)}をスピーカーから降ろす`}
                  >
                    <X size={14} />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {isModerator && raisedHands.length > 0 && (
        <div className="mt-3">
          <div className="text-xs text-muted uppercase mb-1">挙手 — {raisedHands.length}人</div>
          <ul className="space-y-1.5">
            {raisedHands.map((u) => (
              <li key={u.id} className="flex items-center gap-2 text-sm">
                <Avatar src={u.avatarUrl} name={displayNameOf(u)} size={28} />
                <span className="font-medium truncate">{displayNameOf(u)}</span>
                <span className="ml-auto flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => void call("promote", { userId: u.id })}
                    disabled={busy}
                    className="px-2 py-1 text-xs rounded accent-bg text-white disabled:opacity-50"
                  >
                    スピーカーにする
                  </button>
                  <button
                    onClick={() => void call("raise", { action: "lower", userId: u.id })}
                    disabled={busy}
                    className="p-1 rounded hover:bg-tertiary text-muted hover:text-primary disabled:opacity-50"
                    title="挙手を却下する"
                    aria-label={`${displayNameOf(u)}の挙手を却下する`}
                  >
                    <X size={14} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!isSpeaker ? (
          <>
            {state?.handRaised ? (
              <button
                onClick={() => void call("raise", { action: "lower" })}
                disabled={busy || !isThisChannel}
                title={!isThisChannel ? "ステージに参加してから挙手できます" : undefined}
                className="btn-ghost flex items-center gap-1.5 text-sm disabled:opacity-50"
              >
                <Hand size={15} /> 手を下げる
              </button>
            ) : (
              <button
                onClick={() => void call("raise", {})}
                disabled={busy || !isThisChannel}
                title={!isThisChannel ? "ステージに参加してから挙手できます" : undefined}
                className="btn flex items-center gap-1.5 text-sm disabled:opacity-50"
              >
                <Hand size={15} /> 挙手する
              </button>
            )}
            <span className="text-xs text-muted">モデレーターがスピーカーに昇格できます</span>
          </>
        ) : (
          <>
            <span className="text-xs text-muted flex items-center gap-1">
              <Mic size={12} className="text-emerald-400" /> あなたはスピーカーです。話すことができます
            </span>
            {mySpeakerRow && !mySpeakerRow.implicit && (
              <button
                onClick={() => void call("demote", { userId: meId })}
                disabled={busy}
                className="btn-ghost text-sm disabled:opacity-50"
              >
                スピーカーを降りる
              </button>
            )}
          </>
        )}
      </div>

      {isThisChannel && !isSpeaker && (
        <div className="mt-2 text-xs text-muted flex items-center gap-1">
          <MicOff size={12} /> あなたは聴衆です。マイクはミュートされています
        </div>
      )}
      {!isThisChannel && (
        <div className="mt-2 text-xs text-muted">
          ステージに参加するには、下の「音声のみで参加」から参加してください。聴衆として聞くことができます
        </div>
      )}
    </div>
  );
}
