"use client";
import { useRef, useState } from "react";
import { X, Camera, Lock, Users } from "lucide-react";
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
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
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
      const body: any = canEditProfile ? { name: name.trim() || null, iconUrl: iconUrl || null } : {};
      if (isOwner) body.onlyAdminsInvite = onlyAdminsInvite;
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
        className="bg-secondary rounded-2xl w-full max-w-sm p-5 space-y-4"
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
