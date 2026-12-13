"use client";
import { useMemo, useState } from "react";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Instagram, UserRound } from "lucide-react";
import { LogoMark } from "@/components/Logo";
import { compressImage } from "@/lib/upload";
import { cacheCurrentSessionToken, ensureDeviceId } from "@/lib/savedAccounts";
import { transferPushToCurrentUser } from "@/lib/pushClient";

const steps = ["アカウント", "プロフィール", "SNS", "完了"];

export default function RegisterForm({ isAddMode = false }: { isAddMode?: boolean }) {
  const [step, setStep] = useState(0);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [xHandle, setXHandle] = useState("");
  const [instagramHandle, setInstagramHandle] = useState("");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const canAdvance = useMemo(() => {
    // 2026-12-13 日次 #低b: サーバー検証 (validation.ts: パスワード
    // 8〜128字・bio 160字) に合わせる。従来は 6字/300字まで進めて
    // 最後の画面で英語の zod エラーになっていた。
    if (step === 0) return /^[a-zA-Z0-9_]{3,20}$/.test(username) && password.length >= 8 && password.length <= 128 && password === password2;
    if (step === 1) return displayName.trim().length <= 30 && bio.length <= 160;
    return true;
  }, [step, username, password, password2, displayName, bio]);

  const next = () => {
    setError("");
    if (step === 0) {
      if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return setError("ユーザー名は英数字と_のみ、3〜20文字です");
      if (password.length < 8 || password.length > 128) return setError("パスワードは8〜128文字です");
      if (password !== password2) return setError("パスワードが一致しません");
    }
    setStep((s) => Math.min(2, s + 1));
  };

  const pickAvatar = (file: File) => {
    if (!file.type.startsWith("image/")) return setError("画像ファイルを選択してください");
    setError("");
    setAvatarFile(file);
    const url = URL.createObjectURL(file);
    setAvatarPreview(url);
  };

  const handleSubmit = async () => {
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          password,
          displayName: displayName.trim() || undefined,
          bio: bio.trim() || undefined,
          xHandle: xHandle.trim() || undefined,
          instagramHandle: instagramHandle.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || "登録に失敗しました"); setLoading(false); return; }

      ensureDeviceId();
      const login = await signIn("credentials", { username: username.trim(), password, redirect: false });
      if (login?.error) { setError("登録は完了しましたが、自動ログインに失敗しました。ログイン画面から入り直してください"); setLoading(false); return; }

      // 作ったばかりのアカウントもこの端末に保存しておく (元の
      // アカウントへワンタップで戻れるようにするため)。
      await cacheCurrentSessionToken({ username: username.trim(), displayName: displayName.trim() || undefined });
      // 2026-12-13 日次 #2: 登録直後の自動ログインでも、この端末の
      // プッシュ購読を新アカウントへ付け替える (旧アカウントの通知が
      // 届き続けるのを防ぐ)。失敗しても登録は止めない。
      await transferPushToCurrentUser().catch(() => false);

      if (avatarFile) {
        try {
          const avatarUrl = await compressImage(avatarFile, 1024, 0.92, "avatars");
          await fetch("/api/me", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avatarUrl }) });
        } catch {
          // アバターだけ失敗してもアカウント作成は維持する
        }
      }

      setStep(3);
      setTimeout(() => { window.location.href = "/home"; }, 900); // 2026-12-13 日次 #16: 前アカウントのSWRキャッシュ残留防止のため全リロード
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-primary p-4 relative overflow-hidden">
      <div className="w-full max-w-[440px]">
        <div className="text-center mb-7">
          <div className="mb-5 flex justify-center"><LogoMark size={72} rounded="rounded-[20px]" /></div>
          <h1 className="text-[28px] font-black text-primary tracking-tight">Xcord をはじめよう</h1>
          <p className="text-muted mt-2">
            {isAddMode ? "新しいアカウントを作ります。今のアカウントは保存されたまま残ります。" : "最初にプロフィールを整えて、すぐ使える状態にします"}
          </p>
          {isAddMode && (
            <p className="text-sm mt-3">
              <Link href="/home" className="accent hover:underline">← キャンセルしてホームに戻る</Link>
            </p>
          )}
        </div>

        <div className="mb-5 grid grid-cols-4 gap-1.5">
          {steps.map((label, i) => (
            <div key={label} className="space-y-1.5 text-center">
              <div className={`h-1.5 rounded-full ${i <= step ? "bg-[var(--accent)]" : "bg-tertiary"}`} />
              <div className={`text-[11px] ${i === step ? "text-primary font-semibold" : "text-muted"}`}>{label}</div>
            </div>
          ))}
        </div>

        <div className="card">
          {error && <div className="text-sm p-3 rounded-xl bg-red-500/20 text-red-400 mb-4">{error}</div>}

          {step === 0 && (
            <div className="space-y-4">
              <div><label className="block text-sm text-muted mb-1">ユーザー名</label><input className="input" value={username} onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 20))} autoFocus placeholder="your_name" /></div>
              <div><label className="block text-sm text-muted mb-1">パスワード</label><input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              <div><label className="block text-sm text-muted mb-1">パスワード (確認)</label><input type="password" className="input" value={password2} onChange={(e) => setPassword2(e.target.value)} /></div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <div className="text-center"><div className="font-bold text-lg">プロフィールを作ろう</div></div>
              <label className="mx-auto w-28 h-28 rounded-full border-2 border-dashed border-app hover:border-[var(--accent)] flex flex-col items-center justify-center overflow-hidden cursor-pointer transition-colors">
                {avatarPreview ? <img src={avatarPreview} alt="" className="w-full h-full object-cover" /> : <><UserRound size={28} className="text-muted" /><span className="text-xs text-muted mt-1">アイコン</span></>}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) pickAvatar(f); }} />
              </label>
              <div><label className="block text-sm text-muted mb-1">表示名</label><input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value.slice(0, 30))} placeholder="表示名" autoFocus /></div>
              <div><label className="block text-sm text-muted mb-1">自己紹介</label><textarea className="input min-h-28 resize-none" value={bio} onChange={(e) => setBio(e.target.value.slice(0, 160))} placeholder="好きなこと、ひとことなど" /><div className="text-right text-xs text-muted mt-1">{bio.length}/160</div></div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div className="text-center"><div className="font-bold text-lg">SNSを追加</div><div className="text-sm text-muted mt-1">どちらも任意。プロフィールからそのまま公開リンクになります。</div></div>
              <div><label className="block text-sm text-muted mb-1">X ユーザー名</label><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">@</span><input className="input pl-7" value={xHandle} onChange={(e) => setXHandle(e.target.value.replace(/^@+/, "").replace(/\s/g, "").slice(0, 50))} placeholder="example" /></div></div>
              <div><label className="block text-sm text-muted mb-1">Instagram ユーザー名</label><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">@</span><input className="input pl-7" value={instagramHandle} onChange={(e) => setInstagramHandle(e.target.value.replace(/^@+/, "").replace(/\s/g, "").slice(0, 50))} placeholder="example" /></div></div>
              <div className="rounded-xl border border-app bg-tertiary/40 p-3 text-xs text-muted flex gap-2"><Instagram size={16} className="shrink-0" />後から設定変更できます。SNSのパスワードやログイン情報は入力しません。</div>
            </div>
          )}

          {step === 3 && (
            <div className="py-8 text-center"><div className="w-14 h-14 rounded-full bg-green-500/20 text-green-400 mx-auto flex items-center justify-center"><Check /></div><div className="font-bold text-xl mt-4">準備完了！</div><div className="text-muted mt-1">ホームへ移動しています…</div></div>
          )}

          {step < 3 && (
            <div className="flex items-center justify-between gap-3 mt-7">
              {step === 0 ? <Link href="/login" className="btn-ghost">ログインへ</Link> : <button className="btn-ghost inline-flex items-center gap-1.5" onClick={() => { setError(""); setStep((s) => Math.max(0, s - 1)); }}><ArrowLeft size={16} />戻る</button>}
              {step < 2 ? <button className="btn inline-flex items-center gap-1.5 ml-auto" disabled={!canAdvance} onClick={next}>次へ<ArrowRight size={16} /></button> : <button className="btn ml-auto" disabled={loading} onClick={handleSubmit}>{loading ? "作成中…" : "アカウントを作成"}</button>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
