"use client";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import useSWR, { mutate as globalMutate } from "swr";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import {
  X, Smile, Shield, Settings as SettingsIcon, Trash2, Plus, Globe, Lock, Users, Ban,
  Link2, AlertTriangle, Upload, PartyPopper, Hash, Sparkles, ScrollText, Webhook as WebhookIcon, Bot,
  Clock, MoreHorizontal, UserMinus,
} from "lucide-react";
import { compressImage } from "@/lib/upload";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";
import { SERVER_PERMISSIONS, hasServerPermission, topRolePosition } from "@/lib/permissions";
import { getRoleBadgeStyle, getRoleTextStyle, getRoleSwatchStyle, isGradientRole } from "@/lib/roleStyles";
import { VERIFICATION_LEVELS } from "@/lib/serverSafety";
import Avatar from "./Avatar";
import RoleIcon from "./RoleIcon";
import { useModalDialog } from "@/hooks/useModalDialog";
// P2-6: 招待タブは ServerSettingsInvitesTab.tsx に抽出済み (挙動変更なし)。
import ServerSettingsInvitesTab from "./ServerSettingsInvitesTab";
import AuditLogTab from "./AuditLogTab";
import WebhookTab from "./WebhookTab";
import BotTab from "./BotTab";
import dynamic from "next/dynamic";
// P1-6: 絵文字ピッカーは絵文字タブを開くときだけ読み込む。
const EmojiPicker = dynamic(() => import("./EmojiPicker"), { ssr: false });

// 2026-12-15 日次 #5: 非 OK を throw する。従来は 403 等の { error } が
// そのまま data に入り、BAN/絵文字/ロール/招待タブの .map が落ちていた。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as any)?.error || `取得に失敗しました (${r.status})`);
  return data;
};

type Section = "overview" | "roles" | "emoji" | "members" | "invites" | "bans" | "audit" | "webhooks" | "bots";

const NAV_GROUPS: { header: string | null; items: { id: Section; label: string; icon: ReactNode }[] }[] = [
  { header: null, items: [{ id: "overview", label: "概要", icon: <SettingsIcon size={16} /> }] },
  {
    header: "カスタマイズ",
    items: [
      { id: "roles", label: "ロール", icon: <Shield size={16} /> },
      { id: "emoji", label: "絵文字", icon: <Smile size={16} /> },
    ],
  },
  {
    header: "ユーザー管理",
    items: [
      { id: "members", label: "メンバー", icon: <Users size={16} /> },
      { id: "invites", label: "招待", icon: <Link2 size={16} /> },
      { id: "bans", label: "BAN", icon: <Ban size={16} /> },
    ],
  },
  {
    header: "サーバー管理",
    items: [
      { id: "audit", label: "監査ログ", icon: <ScrollText size={16} /> },
      { id: "webhooks", label: "Webhook", icon: <WebhookIcon size={16} /> },
      { id: "bots", label: "Bot", icon: <Bot size={16} /> },
      // 第3波 3-3: 「自動返信」(旧 "ai") はナビから外し、Bot セクション内に統合した
      // (下の bots 分岐で BotTab の下に AiTab を表示)。内部 ID "ai" を他ファイルから
      // 参照している箇所はないことを grep で確認済み (settings/page.tsx の "ai" は
      // 別画面の「AIデータ」タブで無関係)。
    ],
  },
];

const SECTION_LABEL: Record<Section, string> = {
  overview: "概要", roles: "ロール", emoji: "絵文字", members: "メンバー", invites: "招待", bans: "BAN一覧", audit: "監査ログ", webhooks: "Webhook", bots: "Bot",
};

// Discord風のフルページ・サーバー設定画面。
// 左に固定サイドバー(カテゴリ別ナビゲーション)、右に選択中セクションのコンテンツ、
// 右上に丸型の閉じるボタン(ESC対応)を配置する。
export default function ServerSettingsModal({ server, allMembers, onClose, onSaved }: { server: any; allMembers?: any[]; onClose: () => void; onSaved?: () => void }) {
  const { data: session } = useSession();
  const isOwner = server.ownerId === session?.user?.id;
  // 2026-11-24 日次 #4: server.members は50件ずつのページング結果のため、
  // 自分の権限判定など全件を前提にする箇所は allMembers（全件）で見る。
  const membersForLookup = allMembers ?? server.members ?? [];
  const me = membersForLookup.find((m: any) => m.userId === session?.user?.id);
  const myRoles = me?.roles || [];
  const myTopPosition = isOwner ? Infinity : topRolePosition(myRoles);
  const canManageServer = isOwner || hasServerPermission("MANAGE_SERVER", { isOwner: false, roles: myRoles });
  const canManageRoles = isOwner || hasServerPermission("MANAGE_ROLES", { isOwner: false, roles: myRoles });
  const canManageEmojis = isOwner || hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles: myRoles });
  const [section, setSection] = useState<Section>("overview");
  // 2026-12-15 日次 #17: 概要タブの未保存変更。タブ切替でアンマウントされ
  // 無言で消えていたため、切替前に確認する。
  const overviewDirtyRef = useRef(false);
  const switchSection = (next: Section) => {
    if (next === section) return;
    if (section === "overview" && overviewDirtyRef.current
      && !confirm("概要タブに未保存の変更があります。破棄して移動しますか?")) return;
    overviewDirtyRef.current = false;
    setSection(next);
  };
  const panelRef = useRef<HTMLDivElement>(null);
  // D4: Esc閉じ・フォーカストラップ・フォーカス復帰を共通フックへ統一
  // （従来の window keydown リスナーを置き換え。重なったモーダルが
  // ある時は最前面だけが Esc を処理する）。
  useModalDialog({ onClose, panelRef });

  return (
    <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="サーバー設定" className="fixed inset-0 z-50 bg-primary flex flex-col md:flex-row overflow-hidden" style={{ animation: "fadeIn .15s ease" }}>
      {/* サイドバー */}
      <div className="md:w-56 lg:w-60 w-full bg-secondary shrink-0 md:h-full flex md:flex-col border-b md:border-b-0 md:border-r border-app">
        <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2 md:block md:pt-5 md:pb-2">
          <div className="min-w-0">
            <div className="text-[11px] font-bold text-muted uppercase tracking-wide">サーバー設定</div>
            <div className="mt-0.5 text-sm font-semibold truncate md:text-xs md:text-muted md:uppercase">{server.name}</div>
          </div>
          <button onClick={onClose} className="md:hidden text-muted hover:text-primary p-2 -mr-2 shrink-0" aria-label="閉じる">
            <X size={20} />
          </button>
        </div>
        <div className="flex md:flex-col gap-1 md:gap-1 px-3 pb-3 md:pb-0 md:flex-1 min-w-0 md:min-h-0 overflow-x-auto md:overflow-x-visible md:overflow-y-auto overscroll-contain">
          {NAV_GROUPS.map((group, gi) => (
            <div key={gi} className="flex md:block gap-1 md:gap-0 md:mb-3 shrink-0">
              {group.header && (
                <div className="hidden md:block px-2 pt-2 pb-1 text-[11px] font-bold text-muted uppercase tracking-wide">{group.header}</div>
              )}
              {group.items.map((item) => (
                <button
                  key={item.id}
                  onClick={() => switchSection(item.id)}
                  className={`server-settings-nav-btn w-full flex items-center gap-2 px-3 py-2.5 rounded-md text-[13px] font-medium whitespace-nowrap transition-colors shrink-0 min-h-10
                    ${section === item.id ? "bg-tertiary text-primary" : "text-muted hover:bg-tertiary hover:text-primary"}`}
                >
                  {item.icon} <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* コンテンツ (C-U10: 横にはみ出す要素があっても画面全体が横スクロールしないよう
          min-w-0 + overflow-x-hidden を付ける。縦スクロールは維持。ナビの横スクロールは別物で維持) */}
      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="server-settings-content min-w-0 max-w-[720px] mx-auto px-4 sm:px-6 md:px-8 py-6 md:py-8">
          <h2 className="text-2xl md:text-xl font-bold mb-5">{SECTION_LABEL[section]}</h2>
          {section === "overview" && <GeneralTab server={server} allMembers={allMembers} onSaved={onSaved} isOwner={isOwner} canEdit={canManageServer} onDirtyChange={(d) => { overviewDirtyRef.current = d; }} />}
          {section === "roles" && <RolesTab server={server} onSaved={onSaved} isOwner={isOwner} canManage={canManageRoles} myTopPosition={myTopPosition} myRoles={myRoles} />}
          {section === "emoji" && <EmojiTab serverId={server.id} canManage={canManageEmojis} />}
          {section === "members" && <MembersTab server={server} allMembers={allMembers} onSaved={onSaved} />}
          {section === "invites" && <ServerSettingsInvitesTab serverId={server.id} isOwner={isOwner} />}
          {section === "bans" && <BansTab server={server} allMembers={allMembers} />}
          {section === "audit" && <AuditLogTab serverId={server.id} />}
          {section === "webhooks" && <WebhookTab server={server} />}
          {/* 第3波 3-3: 「自動返信」は Bot セクション内に統合。BotTab は触らず、
              その下に区切り＋「自動返信」見出し＋ AiTab を並べる。AiTab の props・API・機能は不変。 */}
          {section === "bots" && (
            <div className="space-y-3">
              <BotTab server={server} />
              <div className="border-t border-app pt-4 space-y-3">
                <h3 className="text-base font-bold">自動返信</h3>
                <AiTab server={server} onSaved={onSaved} canEdit={canManageServer} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 閉じるボタン (Discord風: 丸アイコン + ESC) */}
      <button onClick={onClose} className="hidden md:flex fixed top-6 right-6 flex-col items-center gap-1 text-muted hover:text-primary group">
        <span className="w-9 h-9 rounded-full border-2 border-current flex items-center justify-center group-hover:border-primary transition-colors">
          <X size={18} />
        </span>
        <span className="text-[11px] font-bold">ESC</span>
      </button>
    </div>
  );
}

function GeneralTab({ server, allMembers, onSaved, isOwner, canEdit, onDirtyChange }: { server: any; allMembers?: any[]; onSaved?: () => void; isOwner: boolean; canEdit: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const [name, setName] = useState(server.name || "");
  const [description, setDescription] = useState(server.description || "");
  const [iconUrl, setIconUrl] = useState(server.iconUrl || "");
  const [bannerUrl, setBannerUrl] = useState(server.bannerUrl || "");
  const [isPublic, setIsPublic] = useState(!!server.isPublic);
  const [welcomeEnabled, setWelcomeEnabled] = useState(!!server.welcomeEnabled);
  const [welcomeChannelId, setWelcomeChannelId] = useState(server.welcomeChannelId || "");
  const [welcomeMessage, setWelcomeMessage] = useState(server.welcomeMessage || "");
  const [verificationLevel, setVerificationLevel] = useState(server.verificationLevel || "none");
  const [blockedWordsText, setBlockedWordsText] = useState((server.blockedWords || []).join("\n"));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 2026-12-15 日次 #17: 開いた時点の値を控え、変更した項目だけ PATCH する。
  // 全項目送信だと、設定を開いている間に別管理者が変えた公開設定や
  // ブロックワードまで古い値で巻き戻してしまう。保存成功で控えを更新する。
  const initialRef = useRef({
    name: server.name || "", description: server.description || "",
    iconUrl: server.iconUrl || "", bannerUrl: server.bannerUrl || "",
    isPublic: !!server.isPublic, welcomeEnabled: !!server.welcomeEnabled,
    welcomeChannelId: server.welcomeChannelId || "", welcomeMessage: server.welcomeMessage || "",
    verificationLevel: server.verificationLevel || "none",
    blockedWordsText: (server.blockedWords || []).join("\n"),
  });
  const currentValues = {
    name, description, iconUrl, bannerUrl, isPublic, welcomeEnabled,
    welcomeChannelId, welcomeMessage, verificationLevel, blockedWordsText,
  };
  const toPayload = (v: typeof currentValues) => ({
    name: v.name, description: v.description, iconUrl: v.iconUrl, bannerUrl: v.bannerUrl,
    isPublic: v.isPublic, welcomeEnabled: v.welcomeEnabled,
    welcomeChannelId: v.welcomeChannelId || null, welcomeMessage: v.welcomeMessage || null,
    verificationLevel: v.verificationLevel,
    blockedWords: v.blockedWordsText.split("\n").map((w) => w.trim()).filter(Boolean),
  });
  const dirtyPayload = (() => {
    const cur = toPayload(currentValues) as Record<string, unknown>;
    const ini = toPayload(initialRef.current) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(cur)) {
      if (JSON.stringify(cur[k]) !== JSON.stringify(ini[k])) out[k] = cur[k];
    }
    return out;
  })();
  const isDirty = Object.keys(dirtyPayload).length > 0;
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  // オーナー譲渡用
  const [transferUserId, setTransferUserId] = useState("");
  const [confirmTransfer, setConfirmTransfer] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [transferMsg, setTransferMsg] = useState("");
  // オーナー譲渡の候補は全件から選ぶ（ページングの先頭50件だけでは漏れるため）。
  const transferCandidates = (allMembers ?? server.members ?? []).filter((m: any) => m.userId !== server.ownerId);

  const transfer = async () => {
    if (!transferUserId) return;
    setTransferring(true);
    setTransferMsg("");
    try {
      const res = await fetch(`/api/servers/${server.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: transferUserId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "譲渡に失敗しました");
      setTransferMsg("オーナーを譲渡しました");
      setConfirmTransfer(false);
      setTransferUserId("");
      onSaved?.();
    } catch (e) {
      setTransferMsg(e instanceof Error ? e.message : "譲渡に失敗しました");
    } finally {
      setTransferring(false);
    }
  };
  const textChannels = (server.channels || []).filter((c: any) => c.type === "text");

  const handleIcon = async (file: File) => {
    try {
      const url = await compressImage(file, 512, 0.9, "avatars");
      setIconUrl(url);
    } catch {
      setMsg("画像のアップロードに失敗しました");
    }
  };

  const handleBanner = async (file: File) => {
    try {
      const url = await compressImage(file, 1600, 0.9, "posts");
      setBannerUrl(url);
    } catch {
      setMsg("画像のアップロードに失敗しました");
    }
  };

  const save = async () => {
    if (!isDirty) { setMsg("変更はありません"); return; }
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dirtyPayload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      initialRef.current = { ...currentValues };
      onDirtyChange?.(false);
      setMsg("保存しました");
      onSaved?.();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* C-E6: 概要タブの見分け用プレビュー。現在のバナー＋アイコン＋名前を大きく表示する
          （下のピッカーが編集用、ここは表示のみ。state が変われば連動して変わる）。 */}
      <div className="rounded-xl overflow-hidden border border-app">
        <div className="h-24 sm:h-28 bg-tertiary">
          {bannerUrl && isAllowedPostImageUrl(bannerUrl) ? <img src={optimizedImageUrl(bannerUrl, 1200)} className="w-full h-full object-cover" alt="" /> : null}
        </div>
        <div className="flex items-center gap-3 px-4 py-3">
          {iconUrl && isAllowedPostImageUrl(iconUrl) ? (
            <img src={optimizedImageUrl(iconUrl, 128)} className="w-14 h-14 rounded-2xl object-cover shrink-0" alt="" />
          ) : (
            <div className="w-14 h-14 rounded-2xl accent-bg flex items-center justify-center text-white text-lg font-bold shrink-0">
              {name.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="font-bold truncate">{name}</div>
            {description && <div className="text-xs text-muted truncate">{description}</div>}
          </div>
        </div>
      </div>
      <div>
        <label className="text-sm text-muted flex items-center gap-1.5">サーバーバナー</label>
        <div className="mt-1.5">
          <ServerImagePicker
            preview={bannerUrl}
            fallbackText=""
            onFileSelect={handleBanner}
            buttonLabel="バナー画像を選択(GIFも可)"
            rounded="rounded-lg"
            disabled={!canEdit}
            wide
          />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <ServerImagePicker
          preview={iconUrl}
          fallbackText={name.slice(0, 2).toUpperCase()}
          onFileSelect={handleIcon}
          buttonLabel="アイコンを選択(GIFも可)"
          rounded="rounded-2xl"
          disabled={!canEdit}
        />
      </div>
      <div>
        <label className="text-sm text-muted">サーバー名</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} disabled={!canEdit} />
      </div>
      <div>
        <label className="text-sm text-muted">説明</label>
        <textarea className="input min-h-[70px]" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} disabled={!canEdit} />
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="min-w-0">
          <div className="text-sm font-medium flex items-center gap-1">
            {isPublic ? <Globe size={14} /> : <Lock size={14} />} {isPublic ? "公開サーバー" : "非公開サーバー"}
          </div>
          <div className="text-xs text-muted">「サーバーを探す」に表示するかどうか</div>
        </div>
        <button type="button" role="switch" aria-checked={isPublic} disabled={!canEdit} onClick={() => setIsPublic(!isPublic)}
          className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${isPublic ? "accent-bg" : "bg-tertiary"} ${!canEdit ? "opacity-50" : ""}`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${isPublic ? "translate-x-5" : ""}`} />
        </button>
      </div>

      <div className="border-t border-app pt-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium flex items-center gap-1"><PartyPopper size={14} /> ウェルカムメッセージ</div>
          </div>
          <button type="button" role="switch" aria-checked={welcomeEnabled} disabled={!canEdit} onClick={() => setWelcomeEnabled(!welcomeEnabled)}
            className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${welcomeEnabled ? "accent-bg" : "bg-tertiary"} ${!canEdit ? "opacity-50" : ""}`}>
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${welcomeEnabled ? "translate-x-5" : ""}`} />
          </button>
        </div>
        {welcomeEnabled && (
          <div className="space-y-2 pl-1">
            <div>
              <label className="text-sm text-muted flex items-center gap-1"><Hash size={12} /> 送信するチャンネル</label>
              <select
                className="input"
                value={welcomeChannelId}
                onChange={(e) => setWelcomeChannelId(e.target.value)}
                disabled={!canEdit}
              >
                <option value="">チャンネルを選択</option>
                {textChannels.map((c: any) => (
                  <option key={c.id} value={c.id}>#{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-sm text-muted">メッセージ内容</label>
              <textarea
                className="input min-h-[60px]"
                value={welcomeMessage}
                onChange={(e) => setWelcomeMessage(e.target.value)}
                placeholder="🎉 {user} さんが参加しました。ようこそ!"
                maxLength={500}
                disabled={!canEdit}
              />
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-app pt-4 space-y-3">
        <div className="text-sm font-bold">安全設定</div>
        <div>
          <label className="text-sm text-muted">認証レベル</label>
          <select className="input" value={verificationLevel} onChange={(e) => setVerificationLevel(e.target.value)} disabled={!canEdit}>
            {VERIFICATION_LEVELS.map((lv) => (
              <option key={lv.value} value={lv.value}>{lv.label} — {lv.desc}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-sm text-muted">ブロックワード（1行に1語）</label>
          <textarea
            className="input min-h-[60px]"
            value={blockedWordsText}
            onChange={(e) => setBlockedWordsText(e.target.value)}
            placeholder={"例:\n荒らしに使う言葉\n宣伝したい単語"}
            disabled={!canEdit}
          />
        </div>
      </div>

      {msg && <div className="text-sm text-muted">{msg}</div>}
      {canEdit ? (
        <button className="btn" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
      ) : (
        <div className="text-xs text-muted">この項目を変更する権限がありません</div>
      )}

      {isOwner && (
        <div className="mt-8 border border-red-500/30 rounded-lg p-4 space-y-2">
          <div className="text-sm font-bold flex items-center gap-1.5"><Users size={15} /> オーナーの譲渡</div>
          <div className="text-xs text-muted">譲渡後は取り消せません。</div>
          {transferCandidates.length === 0 ? (
            <div className="text-xs text-muted">譲渡できるメンバーがいません</div>
          ) : (
            <>
              <select className="input" value={transferUserId} onChange={(e) => { setTransferUserId(e.target.value); setConfirmTransfer(false); }}>
                <option value="">譲渡先のメンバーを選択</option>
                {transferCandidates.map((m: any) => (
                  <option key={m.id} value={m.userId}>{m.user?.displayName || m.user?.username || m.userId}</option>
                ))}
              </select>
              {transferUserId && !confirmTransfer && (
                <button className="btn bg-yellow-600 hover:bg-yellow-700 text-sm" onClick={() => setConfirmTransfer(true)}>オーナーを譲渡する</button>
              )}
              {confirmTransfer && (
                <div className="space-y-2">
                  <div className="text-xs text-red-400">本当にオーナーを譲渡しますか? 譲渡後はサーバーの削除やオーナー専用操作ができなくなります。</div>
                  <div className="flex gap-2">
                    <button className="btn-ghost" onClick={() => setConfirmTransfer(false)}>キャンセル</button>
                    <button className="btn bg-red-500 hover:bg-red-600 text-sm" onClick={transfer} disabled={transferring}>{transferring ? "譲渡中..." : "譲渡を確定する"}</button>
                  </div>
                </div>
              )}
              {transferMsg && <div className="text-xs text-muted">{transferMsg}</div>}
            </>
          )}
        </div>
      )}

      {isOwner && (
        <div className="mt-8 border border-red-500/30 rounded-lg p-4 space-y-2">
          <div className="text-sm font-bold text-red-400 flex items-center gap-1.5"><AlertTriangle size={15} /> 危険な操作</div>
          <div className="text-xs text-muted">サーバーを削除すると、チャンネル・メッセージ・ロール・絵文字などすべて削除されます。この操作は取り消せません。</div>
          <button className="btn bg-red-500 hover:bg-red-600 text-sm" onClick={() => setConfirmDelete(true)}>サーバーを削除</button>
        </div>
      )}
      {confirmDelete && <DeleteServerConfirm server={server} onCancel={() => setConfirmDelete(false)} />}
    </div>
  );
}

// AIチャンネル設定タブ: 指定したテキストチャンネルで @Xcord への自動返信を有効にする。
function AiTab({ server, onSaved, canEdit }: { server: any; onSaved?: () => void; canEdit: boolean }) {
  const [aiEnabled, setAiEnabled] = useState(!!server.aiEnabled);
  const [aiChannelId, setAiChannelId] = useState(server.aiChannelId || "");
  const [aiAutoReplyAll, setAiAutoReplyAll] = useState(!!server.aiAutoReplyAll);
  const [aiProvider, setAiProvider] = useState(server.aiProvider || "gemini");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const textChannels = (server.channels || []).filter((c: any) => c.type === "text");

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch(`/api/servers/${server.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiEnabled, aiChannelId: aiChannelId || null, aiAutoReplyAll, aiProvider }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      setMsg("保存しました");
      onSaved?.();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* C-E6: タブ先頭の視覚要素。 */}
      <div className="flex items-center gap-3 rounded-xl border border-app bg-tertiary/30 px-3 py-2.5">
        <span className="w-10 h-10 rounded-lg accent-bg flex items-center justify-center text-white shrink-0">
          <Sparkles size={18} />
        </span>
        <span className="text-sm font-medium">@Xcord</span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium flex items-center gap-1"><Sparkles size={14} /> AIチャンネルを有効にする</div>
        </div>
        <button type="button" role="switch" aria-checked={aiEnabled} disabled={!canEdit} onClick={() => setAiEnabled(!aiEnabled)}
          className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${aiEnabled ? "accent-bg" : "bg-tertiary"} ${!canEdit ? "opacity-50" : ""}`}>
          <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${aiEnabled ? "translate-x-5" : ""}`} />
        </button>
      </div>

      {aiEnabled && (
        <div className="space-y-3 pl-1">
          <div>
            <label className="text-sm text-muted flex items-center gap-1"><Hash size={12} /> AIチャンネル</label>
            <select className="input" value={aiChannelId} onChange={(e) => setAiChannelId(e.target.value)} disabled={!canEdit}>
              <option value="">チャンネルを選択</option>
              {textChannels.map((c: any) => (
                <option key={c.id} value={c.id}>#{c.name}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">全発言に自動返信</div>
            </div>
            <button type="button" role="switch" aria-checked={aiAutoReplyAll} disabled={!canEdit} onClick={() => setAiAutoReplyAll(!aiAutoReplyAll)}
              className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${aiAutoReplyAll ? "accent-bg" : "bg-tertiary"} ${!canEdit ? "opacity-50" : ""}`}>
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${aiAutoReplyAll ? "translate-x-5" : ""}`} />
            </button>
          </div>

          <div>
            <label className="text-sm text-muted">使用プロバイダ</label>
            <select className="input" value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} disabled={!canEdit}>
              <option value="gemini">Gemini(既定)</option>
              <option value="groq">Groq(高速・無料枠)</option>
              <option value="openrouter">OpenRouter(無料モデル)</option>
            </select>
          </div>
        </div>
      )}

      {msg && <div className="text-sm text-muted">{msg}</div>}
      {canEdit ? (
        <button className="btn" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
      ) : (
        <div className="text-xs text-muted">この項目を変更する権限がありません</div>
      )}
    </div>
  );
}

function DeleteServerConfirm({ server, onCancel }: { server: any; onCancel: () => void }) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const match = input.trim() === server.name;

  const del = async () => {
    setDeleting(true);
    setError("");
    try {
      const res = await fetch(`/api/servers/${server.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "削除に失敗しました");
      router.push("/home");
    } catch (e) {
      setError(e instanceof Error ? e.message : "削除に失敗しました");
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[70]" onClick={onCancel}>
      <div className="card w-96 max-w-[90vw] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <h4 className="font-bold mb-2 flex items-center gap-2 text-red-400"><AlertTriangle size={18} /> {server.name} を削除しますか?</h4>
        <p className="text-xs text-muted mb-3">この操作は取り消せません。すべてのチャンネル・メッセージ・ロール・メンバー情報が完全に削除されます。</p>
        <label className="text-xs text-muted">確認のためサーバー名「{server.name}」を入力してください</label>
        <input className="input mt-1 mb-3" value={input} onChange={(e) => setInput(e.target.value)} placeholder={server.name} />
        {error && <div className="text-xs text-red-400 mb-2">{error}</div>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn bg-red-500 hover:bg-red-600" disabled={!match || deleting} onClick={del}>
            {deleting ? "削除中..." : "完全に削除する"}
          </button>
        </div>
      </div>
    </div>
  );
}

function EmojiTab({ serverId, canManage }: { serverId: string; canManage: boolean }) {
  const { data: rawEmojis, error: emojisError, mutate } = useSWR(`/api/servers/${serverId}/emojis`, fetcher);
  // 2026-12-15 日次 #5: 非配列 (エラー形) が来ても .map で落とさない。
  const emojis: any[] = Array.isArray(rawEmojis) ? rawEmojis : [];
  const [name, setName] = useState("");
  const [pendingImageUrl, setPendingImageUrl] = useState("");
  const [pendingAnimated, setPendingAnimated] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const count = emojis.length;

  const handleFile = async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const imageUrl = await compressImage(file, 128, 0.9, "emojis");
      setPendingImageUrl(imageUrl);
      setPendingAnimated(file.type === "image/gif");
    } catch (e) {
      setError(e instanceof Error ? e.message : "画像の準備に失敗しました");
    } finally {
      setUploading(false);
    }
  };

  const saveEmoji = async () => {
    if (!pendingImageUrl) { setError("先に絵文字画像を選択してください"); return; }
    if (!name.trim()) { setError("絵文字名を入力してください(英数字と_のみ)"); return; }
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/servers/${serverId}/emojis`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), imageUrl: pendingImageUrl, animated: pendingAnimated }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "追加に失敗しました");
      setName("");
      setPendingImageUrl("");
      setPendingAnimated(false);
      mutate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "追加に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (emojiId: string) => {
    if (!confirm("この絵文字を削除しますか?")) return;
    const res = await fetch(`/api/servers/${serverId}/emojis/${emojiId}`, { method: "DELETE" });
    if (res.ok) mutate();
    else {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "絵文字の削除に失敗しました。", kind: "discord" } }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="text-xs text-muted">{count}/50 個使用中 <span className="ml-1">GIF（アニメーション）も使えます</span></div>
      {emojisError && <div className="text-sm text-red-400">{emojisError instanceof Error ? emojisError.message : "絵文字の取得に失敗しました"}</div>}
      <div className="grid grid-cols-6 gap-2">
        {emojis.map((e: any) => (
          <div key={e.id} className="relative group">
            <div className="w-full aspect-square rounded-lg bg-tertiary flex items-center justify-center overflow-hidden relative" title={`:${e.name}:`}>
              {/* B1以前の任意ホスト絵文字は描画せず、削除できるよう :name: だけ出す。 */}
              {isAllowedPostImageUrl(e.imageUrl) ? (
                <img loading="lazy" src={optimizedImageUrl(e.imageUrl, 64)} className="w-8 h-8 object-contain" alt={e.name} />
              ) : (
                <span className="text-[11px] font-bold text-muted px-1 text-center break-all">:{e.name}:</span>
              )}
              {(e.animated || /\.gif(\?|$)/i.test(e.imageUrl)) && (
                <span className="absolute top-0.5 left-0.5 text-[11px] font-bold bg-black/60 text-white rounded px-1 py-px">アニメ</span>
              )}
            </div>
            {canManage && (
              <button onClick={() => remove(e.id)}
                className="emoji-delete-btn absolute -top-1.5 -right-1.5 bg-red-500 rounded-full p-0.5 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 transition-opacity">
                <Trash2 size={10} />
              </button>
            )}
            <div className="text-[11px] text-muted text-center truncate mt-0.5">:{e.name}:</div>
          </div>
        ))}
      </div>
      {!canManage ? (
        <div className="text-xs text-muted border-t border-app pt-3">絵文字を管理する権限がありません</div>
      ) : count < 50 ? (
        <div className="border-t border-app pt-3 space-y-3">
          <ServerImagePicker
            preview={pendingImageUrl}
            fallbackText=":)"
            onFileSelect={handleFile}
            buttonLabel={uploading ? "画像を準備中..." : "絵文字画像を選択"}
            rounded="rounded-2xl"
            disabled={uploading || saving}
            square
          />
          <input className="input" placeholder="絵文字名 (例: mywave)" value={name}
            onChange={(e) => setName(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))} maxLength={20} />
          <button className="btn" onClick={saveEmoji} disabled={uploading || saving || !pendingImageUrl || !name.trim()}>{saving ? "追加中..." : "絵文字を追加"}</button>
          {(uploading || saving) && <div className="text-xs text-muted">処理中...</div>}
          {error && <div className="text-xs text-red-400">{error}</div>}
        </div>
      ) : (
        <div className="text-xs text-muted border-t border-app pt-3">上限に達しています。追加するには既存の絵文字を削除してください。</div>
      )}
    </div>
  );
}

function ServerImagePicker({
  preview,
  fallbackText,
  onFileSelect,
  buttonLabel,
  rounded,
  disabled = false,
  square = false,
  wide = false,
}: {
  preview: string;
  fallbackText: string;
  onFileSelect: (file: File) => void | Promise<void>;
  buttonLabel: string;
  rounded: string;
  disabled?: boolean;
  square?: boolean;
  wide?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFileSelect(file);
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        className={`group relative overflow-hidden border border-app bg-tertiary/40 transition active:scale-[0.99] disabled:opacity-50 ${rounded} ${wide ? "w-full h-24" : square ? "w-24 h-24" : "w-16 h-16"}`}
      >
        {preview && isAllowedPostImageUrl(preview) ? (
          <img src={preview} className="w-full h-full object-cover" alt="" />
        ) : wide ? (
          <div className="w-full h-full bg-tertiary" />
        ) : (
          <div className="w-full h-full accent-bg flex items-center justify-center text-white text-xl font-bold">{fallbackText}</div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-black/45 text-white text-[11px] px-2 py-1.5 flex items-center justify-center gap-1.5">
          <Upload size={12} /> {buttonLabel}
        </div>
      </button>
    </div>
  );
}

function RolesTab({ server, onSaved, isOwner, canManage, myTopPosition, myRoles }: { server: any; onSaved?: () => void; isOwner: boolean; canManage: boolean; myTopPosition: number; myRoles: any[] }) {
  const { data: rawRoles, error: rolesError, mutate } = useSWR(`/api/servers/${server.id}/roles`, fetcher, { fallbackData: server.roles });
  // 2026-12-15 日次 #5: 非配列 (エラー形) が来ても落とさず、prop の一覧に寄せる。
  const roles: any[] = Array.isArray(rawRoles) ? rawRoles : (Array.isArray(server.roles) ? server.roles : []);
  const [editing, setEditing] = useState<any | null>(null);
  const [creating, setCreating] = useState(false);
  const [reordering, setReordering] = useState(false);

  const del = async (roleId: string) => {
    if (!confirm("このロールを削除しますか?")) return;
    const res = await fetch(`/api/servers/${server.id}/roles/${roleId}`, { method: "DELETE" });
    if (res.ok) { mutate(); onSaved?.(); }
  };

  const move = async (index: number, dir: -1 | 1) => {
    if (!roles.length) return;
    const target = index + dir;
    if (target < 0 || target >= roles.length) return;
    const next = [...roles];
    [next[index], next[target]] = [next[target], next[index]];
    mutate(next, false);
    setReordering(true);
    try {
      const res = await fetch(`/api/servers/${server.id}/roles/reorder`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roleIds: next.map((r: any) => r.id) }),
      });
      if (!res.ok) throw new Error();
      mutate();
    } catch {
      mutate(); // 失敗時はサーバーの状態に戻す
    } finally {
      setReordering(false);
    }
  };

  if (editing || creating) {
    return (
      <RoleEditor
        serverId={server.id}
        role={editing}
        isOwner={isOwner}
        myRoles={myRoles}
        onCancel={() => { setEditing(null); setCreating(false); }}
        onSaved={() => { setEditing(null); setCreating(false); mutate(); onSaved?.(); }}
      />
    );
  }

  return (
    <div className="space-y-3">
      {rolesError && <div className="text-sm text-red-400">{rolesError instanceof Error ? rolesError.message : "ロールの取得に失敗しました"}</div>}
      {canManage && (
        <button className="btn-ghost border border-app text-sm flex items-center gap-1" onClick={() => setCreating(true)}>
          <Plus size={14} /> ロールを作成
        </button>
      )}
      {roles.length > 0 && (
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-app bg-tertiary/30 px-3 py-2.5">
          {roles.map((r: any) => (
            <span key={r.id} className="inline-flex items-center gap-1.5 rounded-full bg-tertiary/60 px-2 py-1 text-xs font-medium">
              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${isGradientRole(r) ? "role-gradient-swatch" : ""}`} style={getRoleSwatchStyle(r) || { background: "#99AAB5" }} />
              <span className={`truncate ${isGradientRole(r) ? "role-gradient-text" : ""}`} style={getRoleTextStyle(r)}>{r.name}</span>
            </span>
          ))}
        </div>
      )}
      <div className="space-y-1.5">
        {roles.length === 0 && !rolesError && <div className="text-sm text-muted">まだロールがありません</div>}
        {roles.map((r: any, i: number) => {
          const canTouch = isOwner || (canManage && r.position < myTopPosition);
          return (
            <div key={r.id} className="role-list-row flex items-center justify-between gap-2 bg-tertiary/40">
              <div className="flex items-center gap-2 min-w-0">
                <span className={`w-3 h-3 rounded-full shrink-0 ${isGradientRole(r) ? "role-gradient-swatch" : ""}`} style={getRoleSwatchStyle(r) || { background: "#99AAB5" }} />
                <RoleIcon role={r} size={14} />
                <span className={`truncate font-medium ${isGradientRole(r) ? "role-gradient-text" : ""}`} style={getRoleTextStyle(r)}>{r.name}</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {isOwner && (
                  <div className="flex flex-col mr-1">
                    <button disabled={i === 0 || reordering} onClick={() => move(i, -1)} className="text-muted hover:text-primary disabled:opacity-30 leading-none">▲</button>
                    <button disabled={i === roles.length - 1 || reordering} onClick={() => move(i, 1)} className="text-muted hover:text-primary disabled:opacity-30 leading-none">▼</button>
                  </div>
                )}
                {canTouch && <button onClick={() => setEditing(r)} className="text-xs text-muted hover:text-primary">編集</button>}
                {canTouch && !r.isEveryone && <button onClick={() => del(r.id)} className="text-muted hover:text-red-400"><Trash2 size={14} /></button>}
              </div>
            </div>
          );
        })}
      </div>
      {roles.length > 0 && (
        <div className="border-t border-app pt-3">
          <div className="text-xs text-muted mb-2 uppercase">メンバーへの割り当て</div>
          <MemberRoleAssign server={server} roles={roles} canManage={canManage} myTopPosition={myTopPosition} onChanged={() => { mutate(); onSaved?.(); }} />
        </div>
      )}
    </div>
  );
}

function RoleEditor({ serverId, role, isOwner, myRoles, onCancel, onSaved }: { serverId: string; role: any | null; isOwner: boolean; myRoles?: any[]; onCancel: () => void; onSaved: () => void }) {
  const [name, setName] = useState(role?.name || "");
  const [color, setColor] = useState(role?.color || "#5865F2");
  const [secondaryColor, setSecondaryColor] = useState(role?.secondaryColor || "#EB459E");
  const [gradientEnabled, setGradientEnabled] = useState(!!role?.gradientEnabled);
  const [icon, setIcon] = useState<string | null>(role?.icon || null);
  const [permissions, setPermissions] = useState<string[]>(role?.permissions || []);
  const [hoist, setHoist] = useState(!!role?.hoist);
  const [mentionable, setMentionable] = useState(role?.mentionable !== false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const myGrantablePerms = isOwner ? null : new Set((myRoles || []).flatMap((r: any) => r.permissions || []));

  const togglePerm = (id: string) => {
    setPermissions((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  const save = async () => {
    if (!name.trim()) { setError("ロール名は必須です"); return; }
    setSaving(true);
    setError("");
    try {
      const url = role ? `/api/servers/${serverId}/roles/${role.id}` : `/api/servers/${serverId}/roles`;
      const res = await fetch(url, {
        method: role ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, color, secondaryColor: gradientEnabled ? secondaryColor : null, gradientEnabled, icon, permissions, hoist, mentionable }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  const categories = Array.from(new Set(SERVER_PERMISSIONS.map((p) => p.category)));

  return (
    <div className="space-y-3">
      <div>
        <label className="text-sm text-muted">ロール名</label>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
      </div>
      <div>
        <label className="text-sm text-muted">名前の色</label>
        <div className="flex items-center gap-2 mt-1">
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-10 h-10 rounded cursor-pointer" />
          <input className="input flex-1" value={color} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>
      <div>
        <label className="text-sm text-muted">ロールアイコン</label>
        <div className="flex items-center gap-2 mt-1">
          <span className="w-10 h-10 rounded-lg bg-tertiary/60 border border-app flex items-center justify-center shrink-0">
            {icon ? <RoleIcon role={{ icon, name }} size={22} /> : <span className="text-muted text-[11px]">なし</span>}
          </span>
          <EmojiPicker onSelect={(e) => setIcon(e)} />
          {icon && (
            <button type="button" onClick={() => setIcon(null)} className="text-xs text-muted hover:text-red-400">
              削除
            </button>
          )}
        </div>
        <div className="text-[11px] text-muted mt-1">設定すると、このロールを持つメンバーの名前の横にアイコンが表示されます。</div>
      </div>
      <div className="rounded-xl border border-app bg-tertiary/30 p-3 space-y-3">
        <label className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">メンバー一覧で別枠表示する</span>
          <input type="checkbox" className="toggle-switch" checked={hoist} onChange={(e) => setHoist(e.target.checked)} />
        </label>
        <div className="text-[11px] text-muted -mt-1">オンにすると、このロールを持つメンバーがメンバー一覧で「{name || "ロール名"}」の枠にまとめて表示されます。</div>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">このロールをメンション可能にする</span>
          <input type="checkbox" className="toggle-switch" checked={mentionable} onChange={(e) => setMentionable(e.target.checked)} />
        </label>
        <div className="text-[11px] text-muted -mt-1">オフにすると、@{name || "ロール名"} と書いてもメンバーに通知が届きません。</div>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">グラデーション</span>
          <input type="checkbox" className="toggle-switch" checked={gradientEnabled} onChange={(e) => setGradientEnabled(e.target.checked)} />
        </label>
        {gradientEnabled && (
          <div className="space-y-2">
            <label className="text-xs text-muted block">セカンダリカラー</label>
            <div className="flex items-center gap-2">
              <input type="color" value={secondaryColor} onChange={(e) => setSecondaryColor(e.target.value)} className="w-10 h-10 rounded cursor-pointer" />
              <input className="input flex-1" value={secondaryColor} onChange={(e) => setSecondaryColor(e.target.value)} />
            </div>
          </div>
        )}
        <div className="role-preview-card">
          <span className="inline-flex items-center gap-1.5">
            <span className={`text-base font-bold ${gradientEnabled ? "role-gradient-text" : ""}`} style={gradientEnabled ? getRoleTextStyle({ color, secondaryColor, gradientEnabled }) : getRoleTextStyle({ color })}>
              {name || "Preview Role"}
            </span>
            <RoleIcon role={{ icon, name }} size={16} />
          </span>
        </div>
      </div>
      <div>
        <label className="text-sm text-muted">権限</label>
        {categories.map((cat) => (
          <div key={cat} className="mt-2">
            <div className="text-[11px] text-muted uppercase tracking-wide mb-1">{cat}</div>
            <div className="space-y-1.5">
              {SERVER_PERMISSIONS.filter((p) => p.category === cat).map((p) => {
                const grantable = isOwner || myGrantablePerms?.has(p.id);
                return (
                  <label key={p.id} className={`flex items-center gap-2 text-sm ${grantable ? "cursor-pointer" : "opacity-40 cursor-not-allowed"}`}>
                    <input type="checkbox" className="checkbox-custom" checked={permissions.includes(p.id)} disabled={!grantable} onChange={() => togglePerm(p.id)} />
                    {p.label}
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        {!isOwner && <div className="text-[11px] text-muted mt-2">自分が持たない権限は付与できません</div>}
      </div>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <div className="flex gap-2 justify-end">
        <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
        <button className="btn" onClick={save} disabled={saving}>{saving ? "保存中..." : "保存"}</button>
      </div>
    </div>
  );
}

function MembersTab({ server, allMembers, onSaved }: { server: any; allMembers?: any[]; onSaved?: () => void }) {
  // P1-8: キック/BAN ボタンは権限のある人にだけ出す (従来は全員に表示し、API が 403 を返すだけだった)。
  // 階層も見る: 自分と同等以上のロールのメンバーはキック/BAN できない (キック/BAN API と同じ基準)。
  const { data: session } = useSession();
  const isOwner = server.ownerId === session?.user?.id;
  // 2026-11-24 日次 #4: メンバーは50件ずつ段階取得する。親から渡される
  // server.members は先頭50件のため、このタブは自分の SWR で増やしていく。
  // 親と同じキー（membersLimit=50 のとき）になるため SWR のキャッシュは共有される。
  const [membersLimit, setMembersLimit] = useState(50);
  const { data: pagedServer, mutate: mutatePaged } = useSWR(`/api/servers/${server.id}?membersLimit=${membersLimit}`, fetcher);
  const tabMembers = pagedServer?.members ?? server.members ?? [];
  const membersTotal = pagedServer?.membersTotal ?? (server as any)?.membersTotal ?? server.members?.length ?? 0;
  // 自分の権限判定は全件で見る（ページングの先頭50件に自分がいない場合があるため）。
  const me = (allMembers ?? server.members ?? []).find((m: any) => m.userId === session?.user?.id);
  const myRoles = me?.roles || [];
  const myTopPosition = isOwner ? Infinity : topRolePosition(myRoles);
  const canKick = isOwner || hasServerPermission("KICK_MEMBERS", { isOwner: false, roles: myRoles });
  const canBan = isOwner || hasServerPermission("BAN_MEMBERS", { isOwner: false, roles: myRoles });
  const canTimeout = isOwner || hasServerPermission("TIMEOUT_MEMBERS", { isOwner: false, roles: myRoles });
  const [banTarget, setBanTarget] = useState<any | null>(null);
  const [kickTarget, setKickTarget] = useState<any | null>(null);
  // 第3波 3-3: キック/BAN/タイムアウトは行末の … ボタンまたは右クリックで開く
  // メニューに移した (直接ボタンは廃止)。メニューの位置はクリック位置を
  // ビューポート内に収まるようクランプする。
  const [menuTarget, setMenuTarget] = useState<any | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [timeoutSubOpen, setTimeoutSubOpen] = useState(false);
  const closeMenu = () => { setMenuTarget(null); setMenuPos(null); setTimeoutSubOpen(false); };
  const openMenu = (m: any, x: number, y: number) => {
    setMenuTarget(m);
    setTimeoutSubOpen(false);
    setMenuPos({
      x: Math.max(8, Math.min(x, window.innerWidth - 216)),
      y: Math.max(8, Math.min(y, window.innerHeight - 240)),
    });
  };
  const isTimedOut = (m: any) => !!m.timeoutUntil && new Date(m.timeoutUntil).getTime() > Date.now();

  const kick = async (memberId: string) => {
    setKickTarget(null);
    const res = await fetch(`/api/servers/${server.id}/members/${memberId}`, { method: "DELETE" });
    if (res.ok) { mutatePaged(); onSaved?.(); }
    else {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "キックに失敗しました。", kind: "discord" } }));
    }
  };

  // タイムアウトはチャンネル画面の MemberRow / ServerProfileCard と同じ API・同じ時間区分
  // (PATCH /api/servers/:id/members/:memberId/timeout { minutes }、解除は DELETE)。
  // このタブには従来タイムアウト入口が無かったため、メニュー化にあわせて新規追加する。
  const timeoutMember = async (memberId: string, minutes: number) => {
    closeMenu();
    try {
      const res = await fetch(`/api/servers/${server.id}/members/${memberId}/timeout`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ minutes }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "タイムアウトに失敗しました。", kind: "discord" } }));
        return;
      }
      mutatePaged(); onSaved?.();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "タイムアウトに失敗しました。", kind: "discord" } }));
    }
  };

  const clearTimeoutMember = async (memberId: string) => {
    closeMenu();
    try {
      const res = await fetch(`/api/servers/${server.id}/members/${memberId}/timeout`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "タイムアウトの解除に失敗しました。", kind: "discord" } }));
        return;
      }
      mutatePaged(); onSaved?.();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "タイムアウトの解除に失敗しました。", kind: "discord" } }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="text-xs text-muted">メンバー {tabMembers.length} / {membersTotal}人</div>
      <div className="space-y-1.5">
        {tabMembers?.map((m: any) => {
          const targetTop = topRolePosition(m.roles || []);
          const canActOnTarget = m.userId !== server.ownerId && targetTop < myTopPosition;
          // C-E7: 行にロールと参加日を追加する。@everyone は全員に付く基本ロールのため表示対象から外す。
          const displayRoles = (m.roles || []).filter((r: any) => !r.isEveryone);
          const topRole = displayRoles.reduce((top: any, r: any) => (!top || r.position > top.position ? r : top), null);
          const joined = m.joinedAt ? new Date(m.joinedAt) : null;
          const joinedLabel = joined && !isNaN(joined.getTime()) ? joined.toLocaleDateString("ja-JP") : "";
          return (
            <div
              key={m.id}
              className="flex items-center justify-between gap-2 p-1.5 rounded hover:bg-tertiary/40"
              onContextMenu={(e) => {
                // 権限のある人だけ右クリックメニューを開く (P1-8 の判定は維持)。
                if (!canActOnTarget || !(canKick || canBan || canTimeout)) return;
                e.preventDefault();
                openMenu(m, e.clientX, e.clientY);
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Avatar src={m.user.avatarUrl} name={m.user.displayName} size={32} />
                <div className="min-w-0">
                  <span className="block truncate text-sm">{m.user.displayName}</span>
                  {(topRole || joinedLabel) && (
                    <span className="flex items-center gap-2 text-xs text-muted truncate min-w-0">
                      {topRole && (
                        <span className="inline-flex items-center gap-1 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${isGradientRole(topRole) ? "role-gradient-swatch" : ""}`} style={getRoleSwatchStyle(topRole) || { background: "#99AAB5" }} />
                          <span className={`truncate ${isGradientRole(topRole) ? "role-gradient-text" : ""}`} style={getRoleTextStyle(topRole)}>{topRole.name}</span>
                        </span>
                      )}
                      {joinedLabel && <span className="shrink-0">参加 {joinedLabel}</span>}
                    </span>
                  )}
                </div>
              </div>
              {/* 第3波 3-3: 直接のキック/BANボタンは廃止し、… ボタンに集約。
                  タップでも右クリックと同じメニューを開く (タッチ端末対応)。 */}
              {canActOnTarget && (canKick || canBan || canTimeout) && (
                <button
                  type="button"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    openMenu(m, r.right - 200, r.bottom + 4);
                  }}
                  className="p-1.5 rounded-md text-muted hover:bg-tertiary hover:text-primary shrink-0"
                  aria-label={`${m.user.displayName} さんの操作メニュー`}
                  aria-haspopup="menu"
                >
                  <MoreHorizontal size={16} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {/* 2026-11-24 日次 #4: メンバーは50件ずつ追加表示する。 */}
      {membersTotal > tabMembers.length && (
        <button type="button" className="btn-ghost w-full text-sm" onClick={() => setMembersLimit((v) => v + 50)}>
          もっと見る（残り{membersTotal - tabMembers.length}人）
        </button>
      )}

      {/* 第3波 3-3: メンバー操作メニュー (右クリック / … ボタン共通)。
          キック・BAN は既存の確認モーダルへ渡すだけで、確認・API呼び出しは不変。
          タイムアウトはチャンネル画面と同じ API・時間区分。権限のない項目は出さない。 */}
      {menuTarget && menuPos && (
        <>
          <div
            className="fixed inset-0 z-[65]"
            onClick={closeMenu}
            onContextMenu={(e) => { e.preventDefault(); closeMenu(); }}
          />
          <div role="menu" className="fixed z-[66] w-52 rounded-lg border border-app bg-secondary shadow-xl py-1 max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain" style={{ left: menuPos.x, top: menuPos.y }}>
            {canTimeout && !isTimedOut(menuTarget) && (
              <div>
                <button
                  type="button"
                  onClick={() => setTimeoutSubOpen((v) => !v)}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-amber-400 text-sm"
                  aria-expanded={timeoutSubOpen}
                >
                  <Clock size={14} /> タイムアウト
                  <span className="ml-auto text-xs">{timeoutSubOpen ? "▾" : "▸"}</span>
                </button>
                {timeoutSubOpen && (
                  <div className="pl-6 pb-1 flex flex-col">
                    {[["10分", 10], ["1時間", 60], ["1日", 60 * 24], ["1週間", 60 * 24 * 7]].map(([label, minutes]) => (
                      <button
                        key={label as string}
                        type="button"
                        onClick={() => timeoutMember(menuTarget.id, minutes as number)}
                        className="text-left px-2.5 py-1 rounded hover:bg-tertiary text-xs text-muted hover:text-primary"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {canTimeout && isTimedOut(menuTarget) && (
              <button
                type="button"
                onClick={() => clearTimeoutMember(menuTarget.id)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-amber-400 text-sm"
              >
                <Clock size={14} /> タイムアウトを解除
              </button>
            )}
            {canKick && (
              <button
                type="button"
                onClick={() => { const t = menuTarget; closeMenu(); setKickTarget(t); }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-red-400 text-sm"
              >
                <UserMinus size={14} /> キック
              </button>
            )}
            {canBan && (
              <button
                type="button"
                onClick={() => { const t = menuTarget; closeMenu(); setBanTarget(t); }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded hover:bg-tertiary text-red-400 text-sm"
              >
                <Ban size={14} /> BAN
              </button>
            )}
          </div>
        </>
      )}

      {/* P1-8: キックの確認も confirm() ではなく確認モーダルで行う */}
      {kickTarget && (
        <SimpleConfirmModal
          title={`${kickTarget.user.displayName} さんをキックしますか?`}
          message="再参加は可能です。"
          confirmLabel="キックする"
          onConfirm={() => kick(kickTarget.id)}
          onCancel={() => setKickTarget(null)}
        />
      )}

      {banTarget && (
        <BanConfirmModal
          member={banTarget}
          onCancel={() => setBanTarget(null)}
          onConfirm={async (reason) => {
            const res = await fetch(`/api/servers/${server.id}/bans`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ memberId: banTarget.id, reason }),
            });
            if (res.ok) {
              setBanTarget(null);
              globalMutate(`/api/servers/${server.id}/bans`);
              onSaved?.();
            } else {
              const data = await res.json().catch(() => ({}));
              window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "BANに失敗しました。", kind: "discord" } }));
            }
          }}
        />
      )}
    </div>
  );
}

function BansTab({ server, allMembers }: { server: any; allMembers?: any[] }) {
  // P1-8: BAN 解除ボタンは BAN 権限のある人にだけ出す (従来は全員に表示されていた)。
  const { data: session } = useSession();
  const isOwner = server.ownerId === session?.user?.id;
  // 2026-11-24 日次 #4: 自分の権限判定は全件で見る。
  const me = (allMembers ?? server.members ?? []).find((m: any) => m.userId === session?.user?.id);
  const canBan = isOwner || hasServerPermission("BAN_MEMBERS", { isOwner: false, roles: me?.roles || [] });
  const { data: rawBans, error: bansError, mutate } = useSWR(`/api/servers/${server.id}/bans`, fetcher);
  // 2026-12-15 日次 #5: BAN 権限が無いと 403。非配列で落とさずエラー表示にする。
  const bans: any[] = Array.isArray(rawBans) ? rawBans : [];

  const unban = async (banId: string) => {
    const res = await fetch(`/api/servers/${server.id}/bans/${banId}`, { method: "DELETE" });
    if (res.ok) mutate();
  };

  return (
    <div className="space-y-1.5">
      {bansError && <div className="text-sm text-red-400">{bansError instanceof Error ? bansError.message : "BAN一覧の取得に失敗しました"}</div>}
      {!bansError && bans.length === 0 && <div className="text-sm text-muted">BANされたユーザーはいません</div>}
      {bans.map((b: any) => (
        <div key={b.id} className="role-list-row flex items-center justify-between gap-2 bg-tertiary/40">
          <div className="min-w-0">
            <div className="text-sm truncate">{b.user.displayName}</div>
            {b.reason && <div className="text-xs text-muted truncate">理由: {b.reason}</div>}
          </div>
          {canBan && (
            <button onClick={() => unban(b.id)} className="text-xs text-muted hover:text-primary shrink-0">解除</button>
          )}
        </div>
      ))}
    </div>
  );
}

// P1-8: キック確認用の小さな確認モーダル (BanConfirmModal と同じ見た目)。
function SimpleConfirmModal({ title, message, confirmLabel = "実行", onConfirm, onCancel }: { title: string; message?: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" onClick={onCancel}>
      <div className="card w-80 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <h4 className="font-bold mb-2">{title}</h4>
        {message && <p className="text-xs text-muted mb-2">{message}</p>}
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn bg-red-500 hover:bg-red-600" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

function BanConfirmModal({ member, onCancel, onConfirm }: { member: any; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60]" onClick={onCancel}>
      <div className="card w-80 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <h4 className="font-bold mb-2">{member.user.displayName} さんをBANしますか?</h4>
        <p className="text-xs text-muted mb-2">再参加・招待リンクの利用ができなくなります。</p>
        <input className="input mb-3" placeholder="理由(任意)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
        <div className="flex gap-2 justify-end">
          <button className="btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn bg-red-500 hover:bg-red-600" onClick={() => onConfirm(reason)}>BANする</button>
        </div>
      </div>
    </div>
  );
}

function MemberRoleAssign({ server, roles, canManage, myTopPosition, onChanged }: { server: any; roles: any[]; canManage: boolean; myTopPosition: number; onChanged: () => void }) {
  // 2026-11-24 日次 #4: ロール割り当てのメンバー一覧も50件ずつ段階取得する
  // （MembersTab と同じキーなので SWR のキャッシュは共有される）。
  const [membersLimit, setMembersLimit] = useState(50);
  const { data: pagedServer } = useSWR(`/api/servers/${server.id}?membersLimit=${membersLimit}`, fetcher);
  const assignMembers = pagedServer?.members ?? server.members ?? [];
  const membersTotal = pagedServer?.membersTotal ?? (server as any)?.membersTotal ?? server.members?.length ?? 0;
  const toggle = async (memberId: string, roleId: string, has: boolean) => {
    const res = has
      ? await fetch(`/api/servers/${server.id}/members/${memberId}/roles?roleId=${roleId}`, { method: "DELETE" })
      : await fetch(`/api/servers/${server.id}/members/${memberId}/roles`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roleId }),
        });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "ロールの変更に失敗しました。", kind: "discord" } }));
      return;
    }
    onChanged();
  };

  return (
    <div className="space-y-2 max-h-56 overflow-y-auto">
      {assignMembers?.map((m: any) => {
        const memberRoleIds = new Set((m.roles || []).map((r: any) => r.id));
        return (
          <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="truncate min-w-0">{m.user.displayName}</span>
            <div className="flex gap-1 flex-wrap justify-end min-w-0">
              {roles.map((r) => {
                const has = memberRoleIds.has(r.id);
                const canToggle = canManage && r.position < myTopPosition;
                return (
                  <button key={r.id} disabled={!canToggle} onClick={() => toggle(m.id, r.id, has)}
                    className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors ${has ? `${isGradientRole(r) ? "role-gradient-pill role-gradient-text" : "border-transparent text-white"}` : "border-app text-muted hover:bg-tertiary"} ${!canToggle ? "opacity-40 cursor-not-allowed" : ""}`}
                    style={has ? (isGradientRole(r) ? getRoleBadgeStyle(r) : { background: r.color || "#5865F2" }) : undefined}>
                    {r.name}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {/* 2026-11-24 日次 #4: メンバーは50件ずつ追加表示する。 */}
      {membersTotal > assignMembers.length && (
        <button type="button" className="btn-ghost w-full text-xs" onClick={() => setMembersLimit((v) => v + 50)}>
          もっと見る（残り{membersTotal - assignMembers.length}人）
        </button>
      )}
    </div>
  );
}
