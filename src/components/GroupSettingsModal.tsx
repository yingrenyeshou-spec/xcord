"use client";
import { useRef, useState } from "react";
import { X, Camera, Lock, Users, Crown } from "lucide-react";
import { compressImage } from "@/lib/upload";
import Avatar from "./Avatar";

export default function GroupSettingsModal({
  group,
  isOwner,
  canEditProfile,
  onClose,
  onSaved,
}: {
  group: any;
  isOwner: boolean;
  // 2026-11-22 05:41 #7: 名前・アイコン欄は管理人／オーナーだけに露出する。
  // API 側も同じ条件で 403 にするため、ここは表示上のゲート (一般メンバーが
  // 開いても保存できないことが分かるようにする)。
  canEditProfile: boolean;
  onClose: () => void;
  onSaved: (updated: any) => void;
}) {
  const [name, setName] = useState(group.name || "");
  const [iconUrl, setIconUrl] = useState(group.iconUrl || "");
  const [onlyAdminsInvite, setOnlyAdminsInvite] = useState(!!group.onlyAdminsInvite);
  // 2026-12-14 連続スイープ 2141 #15: 開いた時点の値を控え、変更した
  // 項目 (dirty) だけを送信する。従来は全項目送信で、管理人2人が
  // 同時に開くと後から保存した側の古い名前・アイコンが相手の変更を
  // 巻き戻した。比較相手は現在の group prop ではなく開いた時点の
  // スナップショット (prop が更新されると未編集項目まで dirty 化する)。
  const initialRef = useRef({
    name: group.name || "",
    iconUrl: group.iconUrl || "",
    onlyAdminsInvite: !!group.onlyAdminsInvite,
  });
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  // 2026-12-11 連続スイープ 1341 #8: オーナー譲渡 (オーナーのみ)。
  const [transferUserId, setTransferUserId] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const memberCount = group.members?.length || 0;

  const handleIconFile = async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const url = await compressImage(file, 512, 0.9, "avatars");
      setIconUrl(url);
    } catch {
      setError("画像のアップロードに失敗しました");
    } finally {
      setUploading(false);
    }
  };

  // 2026-11-23 2141 #10: 一般メンバーは名前・アイコンも招待制限も変更
  // できず、送る body が {} になって API が 400 になる。変更できる項目が
  // 無いのに保存ボタンだけ生きていたため、送らずに閉じる (ボタンも無効化)。
  const transferCandidates = (group.members || []).filter((m: any) => m.user?.id && m.user.id !== group.creatorId);
  const transferOwner = async () => {
    const target = transferCandidates.find((m: any) => m.user.id === transferUserId);
    if (!target) return;
    const label = target.user.displayName || target.user.username || target.user.id;
    if (!window.confirm(`${label} にグループのオーナーを譲渡しますか？あなたは管理人として残ります。`)) return;
    setTransferring(true);
    setTransferError("");
    try {
      const res = await fetch(`/api/groups/${group.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: transferUserId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "譲渡に失敗しました");
      onSaved(data);
      onClose();
    } catch (e) {
      setTransferError(e instanceof Error ? e.message : "譲渡に失敗しました");
    } finally {
      setTransferring(false);
    }
  };

  const nothingEditable = !canEditProfile && !isOwner;
  const save = async () => {
    if (nothingEditable) {
      onClose();
      return;
    }
    setSaving(true);
    setError("");
    try {
      // 2026-11-22 05:41 #7: 一般メンバーは名前・アイコンを送らない
      // (送ると API 側で 403 になり、onlyAdminsInvite の保存まで失敗するため)。
      // 2026-12-13 連続スイープ 0541 #13: 空名・空アイコンは null ではなく
      // 空文字で送る (API は空文字を null へ変換する。null 送信だと従来は
      // 無視されて名前を消せなかった。API 側でも null を受けるよう直した)。
      const body: any = {};
      if (canEditProfile) {
        if (name.trim() !== initialRef.current.name.trim()) body.name = name.trim();
        if (iconUrl !== initialRef.current.iconUrl) body.iconUrl = iconUrl;
      }
      if (isOwner && onlyAdminsInvite !== initialRef.current.onlyAdminsInvite) body.onlyAdminsInvite = onlyAdminsInvite;
      // #15: 変更が無ければ送らない (空 body は API が 400 にする)。
      if (Object.keys(body).length === 0) {
        onClose();
        return;
      }
      const res = await fetch(`/api/groups/${group.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存に失敗しました");
      onSaved(data);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-secondary rounded-2xl w-full max-w-sm p-5 space-y-4 max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-lg">グループ設定</h2>
          <button onClick={onClose} className="text-muted hover:text-primary p-1">
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleIconFile(file);
              e.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading || !canEditProfile}
            className="relative group disabled:opacity-60"
            title={canEditProfile ? "アイコンを変更" : "アイコンの変更は管理人のみ行えます"}
          >
            <Avatar src={iconUrl} name={name || "グループ"} size={72} />
            <span className="absolute inset-0 rounded-full bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
              <Camera size={20} className="text-white" />
            </span>
          </button>
          {/* 2026-12-16 日次 追加所見: アイコンを削除して既定に戻せる。 */}
          {canEditProfile && iconUrl && (
            <button type="button" onClick={() => setIconUrl("")} disabled={uploading} className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50">
              アイコンを削除
            </button>
          )}
          <div className="text-xs text-muted flex items-center gap-1">
            <Users size={12} /> {memberCount}人のメンバー
          </div>
        </div>

        <div>
          <label className="text-sm text-muted">グループ名</label>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={50}
            placeholder="グループ名を入力"
            disabled={!canEditProfile}
          />
          {!canEditProfile && (
            <div className="text-xs text-muted mt-1">グループ名・アイコンの変更は管理人のみ行えます</div>
          )}
        </div>

        <div className="border-t border-app pt-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium flex items-center gap-1.5">
                <Lock size={13} /> メンバーの招待を管理人限定にする
              </div>
              <div className="text-xs text-muted mt-0.5">
                オンにすると、オーナーと管理人だけがメンバーを招待できます。
                {!isOwner && "(この設定はオーナーのみ変更できます)"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => isOwner && setOnlyAdminsInvite((v) => !v)}
              disabled={!isOwner}
              aria-pressed={onlyAdminsInvite}
              className={`shrink-0 w-11 h-6 rounded-full transition-colors relative disabled:opacity-50 disabled:cursor-not-allowed ${
                onlyAdminsInvite ? "accent-bg" : "bg-tertiary"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                  onlyAdminsInvite ? "translate-x-5" : ""
                }`}
              />
            </button>
          </div>
        </div>

        {isOwner && (
          <div className="border-t border-app pt-3">
            <div className="text-sm font-medium flex items-center gap-1.5">
              <Crown size={13} className="text-amber-400" /> オーナーを譲渡する
            </div>
            <div className="text-xs text-muted mt-0.5 mb-2">
              オーナーを他のメンバーに譲渡します。あなたは管理人として残ります。
            </div>
            <div className="flex gap-2">
              <select
                className="input flex-1 min-w-0"
                value={transferUserId}
                onChange={(e) => setTransferUserId(e.target.value)}
                disabled={transferring}
              >
                <option value="">譲渡先を選択</option>
                {transferCandidates.map((m: any) => (
                  <option key={m.user.id} value={m.user.id}>
                    {m.user.displayName || m.user.username}
                    {m.isAdmin ? "（管理人）" : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={transferOwner}
                disabled={!transferUserId || transferring}
                className="btn text-sm shrink-0 disabled:opacity-50"
              >
                {transferring ? "譲渡中..." : "譲渡する"}
              </button>
            </div>
            {transferError && <div className="text-sm text-red-400 mt-2">{transferError}</div>}
          </div>
        )}

        {error && <div className="text-sm text-red-400">{error}</div>}
        {nothingEditable && (
          <div className="text-xs text-muted">変更できる設定がありません（名前・アイコンは管理人、招待制限はオーナーのみ変更できます）</div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-muted hover:text-primary">
            キャンセル
          </button>
          <button onClick={save} disabled={saving || uploading || nothingEditable} title={nothingEditable ? "変更できる設定がありません" : undefined} className="btn text-sm disabled:opacity-50">
            {saving ? "保存中..." : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
