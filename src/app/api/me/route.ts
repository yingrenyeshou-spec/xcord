import { NextResponse } from "next/server";
import { pushPresenceSettings } from "@/lib/realtimeNotify";
import bcrypt from "bcryptjs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { syncMutualFollowFriendships } from "@/lib/friends";
import { isValidDecorationId, sanitizeBadgeIds } from "@/lib/badges";

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  await syncMutualFollowFriendships(session.user.id);
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      location: true,
      website: true,
      birthday: true,
      avatarUrl: true,
      bannerUrl: true,
      xHandle: true,
      instagramHandle: true,
      onboardingDone: true,
      theme: true,
      accentColor: true,
      uiMode: true,
      isPrivate: true,
      hideOnlineStatus: true,
      status: true,
      customStatus: true,
      avatarDecoration: true,
      badges: true,
      aiPersonaNotes: true,
      createdAt: true,
      isVerified: true,
      isAdmin: true,
      notifyLikes: true,
      notifyReposts: true,
      notifyReplies: true,
      notifyMentions: true,
      notifyFollows: true,
      sensitiveVisibility: true,
    },
  });
  return NextResponse.json(user);
}

export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json();
  const data: any = {};
  if (typeof body.displayName === "string") data.displayName = body.displayName.slice(0, 30);
  if (typeof body.bio === "string") data.bio = body.bio.slice(0, 300);
  if (typeof body.location === "string") data.location = body.location.trim().slice(0, 50) || null;
  if (typeof body.website === "string") {
    const w = body.website.trim().slice(0, 100);
    data.website = w ? (w.startsWith("http://") || w.startsWith("https://") ? w : `https://${w}`) : null;
  }
  if (typeof body.birthday === "string" || body.birthday === null) {
    if (body.birthday === null) data.birthday = null;
    else {
      const d = new Date(body.birthday);
      if (!Number.isNaN(d.getTime())) data.birthday = d;
    }
  }
  if (typeof body.avatarUrl === "string") data.avatarUrl = body.avatarUrl;
  if (typeof body.bannerUrl === "string") data.bannerUrl = body.bannerUrl;
  if (typeof body.xHandle === "string" || body.xHandle === null) data.xHandle = body.xHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
  if (typeof body.instagramHandle === "string" || body.instagramHandle === null) data.instagramHandle = body.instagramHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
  if (typeof body.theme === "string") data.theme = body.theme;
  if (typeof body.accentColor === "string") data.accentColor = body.accentColor;
  if (typeof body.uiMode === "string" && ["discord", "x", "hybrid"].includes(body.uiMode)) data.uiMode = body.uiMode;
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;
  if (typeof body.hideOnlineStatus === "boolean") data.hideOnlineStatus = body.hideOnlineStatus;
  if (typeof body.status === "string" && ["online", "idle", "dnd"].includes(body.status)) data.status = body.status;
  if (typeof body.customStatus === "string") data.customStatus = body.customStatus.trim().slice(0, 100) || null;
  if (typeof body.aiPersonaNotes === "string") data.aiPersonaNotes = body.aiPersonaNotes.slice(0, 12000);
  if (typeof body.avatarDecoration === "string" || body.avatarDecoration === null) {
    data.avatarDecoration = isValidDecorationId(body.avatarDecoration) ? body.avatarDecoration : null;
  }
  if (Array.isArray(body.badges)) data.badges = sanitizeBadgeIds(body.badges);
  for (const key of ["notifyLikes", "notifyReposts", "notifyReplies", "notifyMentions", "notifyFollows"] as const) {
    if (typeof body[key] === "boolean") data[key] = body[key];
  }
  if (typeof body.sensitiveVisibility === "string" && ["show", "blur", "hide"].includes(body.sensitiveVisibility)) {
    data.sensitiveVisibility = body.sensitiveVisibility;
  }

  const requestedUsername = typeof body.username === "string" ? body.username.trim().toLowerCase() : null;
  const wantsUsernameChange = !!requestedUsername;
  const wantsPasswordChange = !!body.newPassword;

  let me: any = null;
  if (wantsUsernameChange || wantsPasswordChange) {
    me = await prisma.user.findUnique({ where: { id: session.user.id } });
    if (!me) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    const ok = await bcrypt.compare(body.currentPassword || "", me.passwordHash);
    if (!ok) return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });
  }

  if (requestedUsername && me && requestedUsername !== me.username) {
    if (!USERNAME_RE.test(requestedUsername)) {
      return NextResponse.json({ error: "ユーザー名は英小文字・数字・_ の3〜20文字で入力してください" }, { status: 400 });
    }
    const exists = await prisma.user.findUnique({ where: { username: requestedUsername }, select: { id: true } });
    if (exists && exists.id !== session.user.id) {
      return NextResponse.json({ error: "そのユーザー名は既に使われています" }, { status: 400 });
    }
    data.username = requestedUsername;
  }

  if (body.newPassword) {
    if (String(body.newPassword).length < 6) {
      return NextResponse.json({ error: "6文字以上必要です" }, { status: 400 });
    }
    data.passwordHash = await bcrypt.hash(body.newPassword, 10);
  }

  const updated = await prisma.user.update({ where: { id: session.user.id }, data });
  // 在席情報はAPI(DB)を正として、Socket.IOサーバー側へ直接反映する
  if (typeof data.hideOnlineStatus === "boolean" || typeof data.status === "string") {
    pushPresenceSettings(session.user.id, { hidden: data.hideOnlineStatus, status: data.status });
  }
  // パスワードハッシュなどの機密項目をレスポンスに含めない
  const { passwordHash: _ph, ...safeUser } = updated as any;
  return NextResponse.json({ ok: true, user: safeUser });
}
