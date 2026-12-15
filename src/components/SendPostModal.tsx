"use client";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { X, Search, Users, Hash, Send, Check } from "lucide-react";
import Avatar from "./Avatar";
import { getSocket } from "@/lib/socket";
import { forbiddenControlChars } from "@/lib/validation";

// 2026-12-10 連続スイープ 1141 #3: 非 OK (429 等) や非配列の応答を [] にする。
// 旧 fetcher は res.ok を見ず r.json() をそのまま返したため、429 の { error }
// が searchResults になり (searchResults || []).filter が throw して
// モーダルがクラッシュした。dmList / groupList / serverList も
// 同じ fetcher を通るため、マウント時の一覧の .map も一緒に守られる。
const fetcher = async (url: string): Promise<any[]> => {
  const r = await fetch(url);
  if (!r.ok) return [];
  const data = await r.json();
  return Array.isArray(data) ? data : [];
};

type SendTarget = {
  key: string; // "dm:<userId>" | "group:<conversationId>" | "channel:<channelId>"
  kind: "dm" | "group" | "channel";
  targetId: string;
  serverId?: string;
  label: string;
  sub?: string;
  avatarLabel: string;
  avatarUrl?: string | null;
};

// 2026-12-08 1141 #11: 送信先を開く導線用 (DM / グループDM / サーバーチャンネル)。
const targetHref = (t: SendTarget) =>
  t.kind === "dm" ? `/dm/${t.targetId}` : t.kind === "group" ? `/groups/${t.targetId}` : t.serverId ? `/servers/${t.serverId}/channels/${t.targetId}` : "/home";

// 2026-12-10 連続スイープ 1141 #8: PostComposer の findControlChar /
// describeControlChar と同じ判定 (forbiddenControlChars を 1文字ずつ当てる)。
// dmCreateSchema は同じ正規表現で弾くため、コメントの制御文字を
// 送信前に検出し、該当文字を明示して止める。
const CONTROL_CHAR_LABELS: Record<number, string> = {
  0x202a: "\u5de6\u304b\u3089\u53f3\u3078\u306e\u57cb\u3081\u8fbc\u307f",
  0x202b: "\u53f3\u304b\u3089\u5de6\u3078\u306e\u57cb\u3081\u8fbc\u307f",
  0x202c: "\u65b9\u5411\u5236\u5fa1\u306e\u7d42\u4e86",
  0x202d: "\u5de6\u304b\u3089\u53f3\u3078\u306e\u4e0a\u66f8\u304d",
  0x202e: "\u53f3\u304b\u3089\u5de6\u3078\u306e\u4e0a\u66f8\u304d",
  0x2066: "\u5de6\u304b\u3089\u53f3\u3078\u306e\u5206\u96e2",
  0x2067: "\u53f3\u304b\u3089\u5de6\u3078\u306e\u5206\u96e2",
  0x2068: "\u6700\u521d\u306e\u5f37\u3044\u6587\u5b57\u306b\u3088\u308b\u5206\u96e2",
  0x2069: "\u5206\u96e2\u306e\u7d42\u4e86",
};
const describeControlChar = (ch: string): string => {
  const cp = ch.codePointAt(0) ?? 0;
  const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
  const label = CONTROL_CHAR_LABELS[cp];
  return label ? `${hex}\uFF08${label}\uFF09` : `${hex}\u306e\u5236\u5fa1\u6587\u5b57`;
};
const findControlChar = (s: string): string | null => {
  for (const ch of s) {
    if (!forbiddenControlChars.test(ch)) return ch;
  }
  return null;
};

export default function SendPostModal({
  postUrl,
  postAuthorName,
  onClose,
}: {
  postUrl: string;
  postAuthorName?: string;
  onClose: () => void;
}) {
  const { data: session } = useSession();
  const meId = session?.user?.id;

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  // 2026-12-10 連続スイープ 1141 #3: キー入力のたびに
  // /api/users/search を発行すると 30回/分の制限に当たるため
  // 約 300ms デバウンスする (ローカル一覧の絞り込みは生入力のまま即時に行う)。
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);
  const [selected, setSelected] = useState<Map<string, SendTarget>>(new Map());
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);
  const [failCount, setFailCount] = useState(0);
  // 2026-12-10 連続スイープ 1141 #4: 部分失敗時に成功済みの件数 (リトライ表示用)。
  const [sentCount, setSentCount] = useState(0);
  // 2026-12-10 連続スイープ 1141 #8: コメントの制御文字エラー。
  const [commentError, setCommentError] = useState<string | null>(null);
  // 2026-12-08 1141 #11: 送信成功後に開く導線を出すための送信先一覧。
  const [sentTargets, setSentTargets] = useState<SendTarget[]>([]);

  const { data: dmList } = useSWR("/api/dm", fetcher);
  const { data: groupList } = useSWR("/api/groups", fetcher);
  const { data: serverList } = useSWR("/api/servers", fetcher);
  const trimmedQuery = query.trim();
  const debouncedTrimmedQuery = debouncedQuery.trim();
  const { data: searchResults } = useSWR(
    debouncedTrimmedQuery ? `/api/users/search?q=${encodeURIComponent(debouncedTrimmedQuery)}` : null,
    fetcher
  );

  const dmTargets: SendTarget[] = useMemo(
    () =>
      (dmList || []).map((c: any) => ({
        key: `dm:${c.partner.id}`,
        kind: "dm" as const,
        targetId: c.partner.id,
        label: c.partner.displayName,
        sub: `@${c.partner.username}`,
        avatarLabel: c.partner.displayName,
        avatarUrl: c.partner.avatarUrl,
      })),
    [dmList]
  );

  const knownPartnerIds = useMemo(() => new Set(dmTargets.map((t) => t.targetId)), [dmTargets]);

  const searchTargets: SendTarget[] = useMemo(
    () =>
      // 2026-12-11 連続スイープ 1941 #5: クエリが空のときは検索結果を出さない。
      // SWR キーが null だと searchResults は直前の配列を保持するため、
      // そのまま使うと検索欄を消しても古い検索ユーザーが DM 欄に残り続ける。
      !debouncedTrimmedQuery
        ? []
        : (searchResults || [])
            .filter((u: any) => u.id !== meId && !knownPartnerIds.has(u.id))
            .map((u: any) => ({
              key: `dm:${u.id}`,
              kind: "dm" as const,
              targetId: u.id,
              label: u.displayName,
              sub: `@${u.username}`,
              avatarLabel: u.displayName,
              avatarUrl: u.avatarUrl,
            })),
    [searchResults, knownPartnerIds, meId, debouncedTrimmedQuery]
  );

  const groupTargets: SendTarget[] = useMemo(
    () =>
      (groupList || []).map((g: any) => {
        const groupName = g.name || g.members?.map((m: any) => m.user.displayName).join(", ") || "グループDM";
        return {
          key: `group:${g.id}`,
          kind: "group" as const,
          targetId: g.id,
          label: groupName,
          sub: `${g.members?.length || 0}人`,
          avatarLabel: groupName,
          avatarUrl: g.iconUrl,
        };
      }),
    [groupList]
  );

  const channelTargets: SendTarget[] = useMemo(() => {
    const list: SendTarget[] = [];
    for (const server of serverList || []) {
      for (const ch of server.channels || []) {
        if (ch.type !== "text") continue;
        // 2026-12-08 1141 #6: アーカイブ済みスレッドは送信できないため一覧に出さない。
        if (ch.archivedAt) continue;
        // 2026-12-12 連続スイープ 0341 #5: 送信できないチャンネル
        // (お知らせの非管理者／SEND_MESSAGES 拒否) は一覧に出さない。
        // canSend は /api/servers が messages ルートの 403 条件と同型で付ける。
        // canSend が無い古い応答では従来どおり出す (=== false のときだけ除外)。
        if (ch.canSend === false) continue;
        list.push({
          key: `channel:${ch.id}`,
          kind: "channel" as const,
          targetId: ch.id,
          serverId: server.id,
          label: `#${ch.name}`,
          sub: server.name,
          avatarLabel: server.name,
          avatarUrl: server.iconUrl,
        });
      }
    }
    return list;
  }, [serverList]);

  const q = trimmedQuery.toLowerCase();
  const matches = (t: SendTarget) =>
    !q || t.label.toLowerCase().includes(q) || (t.sub || "").toLowerCase().includes(q);

  const filteredDm = [...dmTargets, ...searchTargets].filter(matches);
  const filteredGroups = groupTargets.filter(matches);
  const filteredChannels = channelTargets.filter(matches);
  const noResults =
    trimmedQuery && filteredDm.length === 0 && filteredGroups.length === 0 && filteredChannels.length === 0;

  const toggle = (t: SendTarget) => {
    // 2026-12-12 連続スイープ 1941 #13: 送信中 (および送信完了後) は宛先を
    // 変更できない。send は開始時点の selected でジョブを作るため、送信中に
    // 追加した宛先は未送信なのに「送信しました」表示になっていた。
    if (sending || done) return;
    if (selected.has(t.key)) {
      setSelected((prev) => {
        const next = new Map(prev);
        next.delete(t.key);
        return next;
      });
      return;
    }
    // 2026-12-08 1141 #5: 宛先上限 (合計10件・チャンネル8件)。
    // レート制限 (DM 10回・チャンネル 8回・グループ 10回／10秒) を超えると
    // 超過分が 429 で部分失敗するため、選ぶ時点で断る。
    if (selected.size >= 10) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "一度に送れるのは10件までです", kind: "discord" } }));
      return;
    }
    if (t.kind === "channel" && Array.from(selected.values()).filter((x) => x.kind === "channel").length >= 8) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "チャンネルは一度に8件までです", kind: "discord" } }));
      return;
    }
    setSelected((prev) => {
      const next = new Map(prev);
      next.set(t.key, t);
      return next;
    });
  };

  const send = async () => {
    if (selected.size === 0 || sending) return;
    // 2026-12-10 連続スイープ 1141 #8: 送信前にコメントの
    // 制御文字を検査し、該当文字を明示して止める
    // (dmCreateSchema で全宛先が 400 になるのを防ぐ)。
    const badChar = findControlChar(comment);
    if (badChar) {
      setCommentError(`コメントに${describeControlChar(badChar)}が含まれています。見えない文字を削除してから送信してください。`);
      return;
    }
    setCommentError(null);
    setSending(true);
    setFailCount(0);
    setSentCount(0);
    const content = comment.trim() ? `${comment.trim()}\n${postUrl}` : postUrl;

    const jobs = Array.from(selected.values()).map(async (t) => {
      if (t.kind === "dm") {
        const res = await fetch(`/api/dm/${t.targetId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        const msg = await res.json();
      } else if (t.kind === "group") {
        const res = await fetch(`/api/groups/${t.targetId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        const msg = await res.json();
      } else {
        const res = await fetch(`/api/channels/${t.targetId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images: [] }),
        });
        if (!res.ok) throw new Error("send failed");
        await res.json();
        // チャンネルメッセージはAPIの保存成功時にサーバーから配信される。
      }
      return t;
    });

    const results = await Promise.allSettled(jobs);
    const succeeded = results
      .filter((r): r is PromiseFulfilledResult<SendTarget> => r.status === "fulfilled")
      .map((r) => r.value);
    const fails = results.length - succeeded.length;
    setSending(false);

    // 2026-12-12 連続スイープ 0341 #6: 成功分を sentTargets に和集合で蓄積する。
    // 従来は成功時の置き換えだけで、部分失敗→再送の成功時に最初の成功分が
    // 「送信先を開く」から漏れていた。キーで重複を除く。
    if (succeeded.length > 0) {
      setSentTargets((prev) => {
        const seen = new Set(prev.map((t) => t.key));
        return [...prev, ...succeeded.filter((t) => !seen.has(t.key))];
      });
    }

    if (fails === 0) {
      setDone(true);
      // 2026-12-08 1141 #11: 成功後は自動クローズせず、送信先への導線を出す。
    } else {
      setFailCount(fails);
      setSentCount(succeeded.length);
      // 2026-12-10 連続スイープ 1141 #4: 成功した宛先を選択から外す。
      // そのままではリトライが成功済みへも再送信し、重複メッセージになった。
      if (succeeded.length > 0) {
        setSelected((prev) => {
          const next = new Map(prev);
          for (const t of succeeded) next.delete(t.key);
          return next;
        });
      }
    }
  };

  const Row = ({ t }: { t: SendTarget }) => {
    const isSelected = selected.has(t.key);
    return (
      <button
        type="button"
        onClick={() => toggle(t)}
        disabled={sending || done}
        className={`w-full flex items-center gap-2.5 p-2 rounded-xl text-left transition-colors disabled:opacity-60 ${
          isSelected ? "bg-tertiary" : "hover:bg-tertiary/60"
        }`}
      >
        <Avatar src={t.avatarUrl} name={t.avatarLabel} size={34} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold truncate flex items-center gap-1">
            {t.kind === "channel" && <Hash size={12} className="text-muted shrink-0" />}
            <span className="truncate">{t.label}</span>
          </div>
          {t.sub && <div className="text-xs text-muted truncate">{t.sub}</div>}
        </div>
        <span
          className={`shrink-0 w-5 h-5 rounded-full border flex items-center justify-center ${
            isSelected ? "bg-[var(--accent)] border-[var(--accent)] text-white" : "border-app"
          }`}
        >
          {isSelected && <Check size={13} />}
        </span>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-3" onClick={onClose}>
      <div className="card w-full max-w-md modal-panel flex flex-col" style={{ maxHeight: "calc(100dvh - 1.5rem)" }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3 shrink-0">
          <h3 className="font-bold text-lg">
            {postAuthorName ? `${postAuthorName}さんの投稿を送信` : "投稿を送信"}
          </h3>
          <button onClick={onClose} className="text-muted hover:text-primary">
            <X size={18} />
          </button>
        </div>

        <div className="relative mb-3 shrink-0">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="input pl-9"
            placeholder="友達・グループ・チャンネルを検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 space-y-3 pr-0.5 overscroll-contain">
          {filteredDm.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">ダイレクトメッセージ</div>
              <div className="space-y-0.5">
                {filteredDm.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {filteredGroups.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">グループDM</div>
              <div className="space-y-0.5">
                {filteredGroups.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {filteredChannels.length > 0 && (
            <div>
              <div className="text-xs font-bold text-muted px-1 mb-1 uppercase tracking-wide">サーバーのチャンネル</div>
              <div className="space-y-0.5">
                {filteredChannels.map((t) => <Row key={t.key} t={t} />)}
              </div>
            </div>
          )}
          {noResults && (
            <div className="text-sm text-muted text-center py-6 flex flex-col items-center gap-2">
              <Users size={20} />
              一致する送信先が見つかりません
            </div>
          )}
        </div>

        <div className="mt-3 pt-3 border-t border-app shrink-0 min-h-0 max-h-[45dvh] overflow-y-auto overscroll-contain">
          {selected.size > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {Array.from(selected.values()).map((t) => (
                <span key={t.key} className="text-xs bg-tertiary px-2 py-1 rounded-full flex items-center gap-1">
                  {t.kind === "channel" ? `#${t.label.replace(/^#/, "")}` : t.label}
                  <button onClick={() => toggle(t)} disabled={sending || done} className="disabled:opacity-40">
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            className="input mb-2"
            placeholder="コメントを追加(任意)"
            disabled={sending || done}
            value={comment}
            onChange={(e) => { setComment(e.target.value); if (commentError) setCommentError(null); }}
            maxLength={300}
          />
          {commentError && (
            <div className="text-xs text-red-400 mb-2">{commentError}</div>
          )}
          {failCount > 0 && (
            <div className="text-xs text-red-400 mb-2">
              {sentCount > 0
                ? `${sentCount}件送信済みです。残り${failCount}件を再送できます。`
                : `${failCount}件の送信に失敗しました。もう一度お試しください。`}
            </div>
          )}
          {done && sentTargets.length > 0 && (
            <div className="mb-2 space-y-1">
              <div className="text-xs text-muted">送信しました。送信先を開く:</div>
              {sentTargets.map((t) => (
                <a key={t.key} href={targetHref(t)} className="flex items-center justify-between gap-2 text-sm px-2 py-1 rounded-lg hover:bg-tertiary">
                  <span className="truncate">{t.kind === "channel" ? `#${t.label.replace(/^#/, "")}` : t.label}</span>
                  <span className="text-xs text-muted shrink-0">開く →</span>
                </a>
              ))}
            </div>
          )}
          <button
            className="btn w-full flex items-center justify-center gap-2"
            onClick={done ? onClose : send}
            disabled={sending || (!done && selected.size === 0)}
          >
            {done ? (
              <>
                <Check size={16} /> 送信しました (閉じる)
              </>
            ) : sending ? (
              "送信中..."
            ) : (
              <>
                <Send size={15} />
                {selected.size > 0 ? `${selected.size}件に送信` : "送信"}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
