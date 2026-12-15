"use client";
import { useEffect, useState } from "react";
import { optimizedAvatarUrl } from "@/lib/imagekitUrl";
import { signIn } from "next-auth/react";
import Link from "next/link";
import { AlertTriangle, Check, LockKeyhole, UserRound } from "lucide-react";
import { readSavedAccounts, ensureDeviceId, reissueSwitchTokenAfterCredentialChange, saveAccount } from "@/lib/savedAccounts";
import { transferPushToCurrentUser } from "@/lib/pushClient";
import { LogoMark } from "@/components/Logo";

export default function RecoverAccountForm() {
  const [candidate, setCandidate] = useState<any>(null);
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [xHandle, setXHandle] = useState("");
  const [instagramHandle, setInstagramHandle] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  // C4: 使い捨ての復旧コード (設定画面でログイン中に発行したもの)。必須。
  const [recoveryCode, setRecoveryCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/account-recovery/status", { cache: "no-store" });
        const data = await res.json();
        if (!data.recoverable) {
          // 2026-12-06 連続スイープ 0741 #2: username_taken のときは汎用文言
          // ではなく区別して表示する（status API は reason: "username_taken"
          // を返す。ポリシー部分＝ユーザー名予約・別名復旧は決定待ちのため
          // ここでは表示の区別のみ行う）。
          if (data.reason === "username_taken") {
            setError("その名前は既に使われています。削除したアカウントのユーザー名が他の人に登録されたため、この名前では復旧できません。");
          } else {
            setError("このブラウザには復旧できるXCORDアカウントが見つかりません。");
          }
          return;
        }
        setCandidate(data.user);
        const saved = readSavedAccounts().find((a) => a.username === data.user.username);
        setDisplayName(saved?.displayName || data.user.username);
        setBio(saved?.bio || "");
        setAvatarUrl(saved?.avatarUrl || data.user.image || null);
        setXHandle(saved?.xHandle || "");
        setInstagramHandle(saved?.instagramHandle || "");
      } catch {
        setError("復旧情報の確認に失敗しました。");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const restore = async () => {
    setError("");
    if (!candidate) return;
    if (!recoveryCode.trim()) return setError("復旧コードを入力してください (設定 → アカウント管理でログイン中に発行したもの)");
    // 2026-12-13 日次 #低b: サーバー検証 (passwordSchema 8〜128字・
    // bioSchema 160字・表示名30字) に合わせ、日本語で先に弾く。
    if (password.length < 8 || password.length > 128) return setError("新しいパスワードは8〜128文字にしてください");
    if (bio.trim().length > 160) return setError("自己紹介は160文字以内にしてください");
    if (displayName.trim().length > 30) return setError("表示名は30文字以内にしてください");
    if (password !== password2) return setError("パスワードが一致しません");
    setSaving(true);
    try {
      const res = await fetch("/api/account-recovery/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password,
          recoveryCode: recoveryCode.trim(),
          displayName: displayName.trim() || candidate.username,
          bio: bio.trim() || undefined,
          avatarUrl: avatarUrl || undefined,
          xHandle: xHandle.trim() || undefined,
          instagramHandle: instagramHandle.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "復旧に失敗しました");
        setSaving(false);
        return;
      }

      ensureDeviceId();
    const login = await signIn("credentials", { username: candidate.username, password, redirect: false });
      if (login?.error) {
        // 2026-12-15 連続スイープ 0741 #5: 使用済み復旧コードの
        // 入力を消し、旧アカウントの失効済み切替トークンを保存行
        // から破棄する (有効表示のまま残さない)。
        setRecoveryCode("");
        if (readSavedAccounts().some((a) => a.username === candidate.username)) {
          saveAccount({ username: candidate.username, switchToken: "", switchTokenStatus: "missing" });
        }
        setError("復旧は完了しましたが、自動ログインに失敗しました。ログイン画面から新しいパスワードで入ってください。");
        setSaving(false);
        return;
      }
      // 2026-12-13 日次 #2: 復旧直後の自動ログインでも、この端末の
      // プッシュ購読を復旧したアカウントへ付け替える。失敗しても
      // 復旧は止めない。
      await transferPushToCurrentUser().catch(() => false);
      // 2026-12-15 連続スイープ 0741 #5: 復旧で旧切替トークンは
      // 失効しているため破棄して再発行し、使用済み復旧コードの
      // 入力も消す。失敗しても復旧自体は成功扱い (missing として
      // 次回表示時に再発行される)。
      setRecoveryCode("");
      await reissueSwitchTokenAfterCredentialChange({
        username: candidate.username,
        displayName: displayName.trim() || candidate.username,
        avatarUrl,
      }).catch(() => false);
      setDone(true);
      setTimeout(() => { window.location.href = "/home"; }, 800); // 2026-12-13 日次 #16: 前アカウントのSWRキャッシュ残留防止のため全リロード
    } catch {
      setError("通信に失敗しました。");
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-primary p-4">
      <div className="w-full max-w-lg">
        <div className="text-center mb-7">
          <div className="mb-4 flex justify-center"><LogoMark size={58} /></div>
          <h1 className="text-3xl font-bold text-primary">アカウントを復旧</h1>
          <p className="text-muted mt-2">このブラウザに残っているXCORDのログイン情報から、アカウントを再作成します。</p>
        </div>

        <div className="card space-y-5">
          {loading ? <div className="py-10 text-center text-muted">復旧できるアカウントを確認中…</div> : !candidate ? (
            <div className="py-8 text-center space-y-3">
              <AlertTriangle className="mx-auto text-amber-400" size={34} />
              <div className="font-semibold">復旧情報がありません</div>
              <div className="text-sm text-muted">古いセッションCookieが残っているブラウザで開いてください。</div>
              <Link href="/login" className="btn inline-flex">ログイン画面へ</Link>
            </div>
          ) : done ? (
            <div className="py-10 text-center"><div className="w-14 h-14 rounded-full bg-green-500/20 text-green-400 mx-auto flex items-center justify-center"><Check /></div><div className="font-bold text-xl mt-4">復旧完了</div><div className="text-muted mt-1">ホームへ移動しています…</div></div>
          ) : (
            <>
              <div className="rounded-2xl border border-amber-400/20 bg-amber-400/10 p-4 text-sm">
                <div className="font-semibold flex items-center gap-2"><LockKeyhole size={16} />検出されたアカウント</div>
                <div className="mt-1 text-muted">@{candidate.username}</div>
                <div className="mt-2 text-xs text-muted">パスワード自体はCookieから復元できないため、ここで新しいパスワードを設定します。</div>
              </div>

              <div className="flex items-center gap-3 rounded-2xl bg-tertiary/40 p-3">
                <div className="w-14 h-14 rounded-full overflow-hidden accent-bg flex items-center justify-center text-white font-bold shrink-0">
                  {avatarUrl ? <img src={optimizedAvatarUrl(avatarUrl, 128)} alt="" className="w-full h-full object-cover" /> : <UserRound />}
                </div>
                <div className="min-w-0"><div className="font-semibold truncate">{displayName || candidate.username}</div><div className="text-xs text-muted">@{candidate.username}</div></div>
              </div>

              {error && <div className="text-sm p-3 rounded-xl bg-red-500/20 text-red-400">{error}</div>}
              <div><label className="block text-sm text-muted mb-1">表示名</label><input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value.slice(0, 30))} /></div>
              <div><label className="block text-sm text-muted mb-1">自己紹介</label><textarea className="input min-h-24 resize-none" value={bio} onChange={(e) => setBio(e.target.value.slice(0, 160))} /></div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div><label className="block text-sm text-muted mb-1">X</label><input className="input" value={xHandle} onChange={(e) => setXHandle(e.target.value.replace(/^@+/, "").slice(0, 50))} placeholder="ユーザー名（任意）" /></div>
                <div><label className="block text-sm text-muted mb-1">Instagram</label><input className="input" value={instagramHandle} onChange={(e) => setInstagramHandle(e.target.value.replace(/^@+/, "").slice(0, 50))} placeholder="ユーザー名（任意）" /></div>
              </div>
              <div><label className="block text-sm text-muted mb-1">新しいパスワード</label><input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
              <div><label className="block text-sm text-muted mb-1">新しいパスワード（確認）</label><input type="password" className="input" value={password2} onChange={(e) => setPassword2(e.target.value)} /></div>
              <div>
                <label className="block text-sm text-muted mb-1">復旧コード</label>
                <input className="input font-mono" value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} placeholder="設定画面で発行したコード" autoComplete="off" />
                <p className="text-xs text-muted mt-1">ログイン中に設定 → アカウント管理で発行した使い捨てコードです。コードがない場合は復旧できません。アカウント削除の前に発行しておいてください。</p>
              </div>
              <button type="button" className="btn w-full" disabled={saving} onClick={restore}>{saving ? "復旧中…" : "このアカウントを復旧する"}</button>
              <Link href="/login" className="btn-ghost w-full justify-center">ログイン画面へ戻る</Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
