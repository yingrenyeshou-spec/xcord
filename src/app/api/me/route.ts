import { NextResponse } from "next/server";
import { pushPresenceSettings } from "@/lib/realtimeNotify";
import bcrypt from "bcryptjs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isValidDecorationId, sanitizeBadgeIds } from "@/lib/badges";
import { isRateLimited } from "@/lib/rateLimit";
import { safeHref } from "@/lib/safeHref";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { bioSchema, forbiddenControlChars, isValidAccentColor, isValidThemeId } from "@/lib/validation";

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 相互フォロー同期はここでは行わない（30秒ポーリングの GET が毎回書き込むため）。
  // 同期はログイン時（auth.ts の jwt コールバック）とフォロー成立時（follow ルート）で行う。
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
      notifyBanner: true,
      sensitiveVisibility: true,
    },
  });
  return NextResponse.json(user);
}

export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // プロフィール更新は DB 書き込みを伴うため、1分に30回まで。
  if (isRateLimited(`me:patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "更新回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const data: any = {};
  if (typeof body.displayName === "string") {
    const v = body.displayName.slice(0, 30);
    if (!forbiddenControlChars.test(v)) return NextResponse.json({ error: "表示名に制御文字は使用できません" }, { status: 400 });
    data.displayName = v;
  }
  if (typeof body.bio === "string") {
    const parsed = bioSchema.safeParse(body.bio.slice(0, 160));
    if (!parsed.success) return NextResponse.json({ error: "自己紹介に制御文字は使用できません" }, { status: 400 });
    data.bio = parsed.data ?? null;
  }
  if (typeof body.location === "string") {
    const v = body.location.trim().slice(0, 50) || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "場所に制御文字は使用できません" }, { status: 400 });
    data.location = v;
  }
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
  // avatarUrl / bannerUrl は http(s) のみ・1000文字まで。無効な値は null にする
  // (website と同じく生の入力をそのまま保存しない)。
  if (typeof body.avatarUrl === "string") data.avatarUrl = safeHref(body.avatarUrl.trim().slice(0, 1000));
  if (typeof body.bannerUrl === "string") data.bannerUrl = safeHref(body.bannerUrl.trim().slice(0, 1000));
  if (typeof body.xHandle === "string" || body.xHandle === null) data.xHandle = body.xHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
  if (typeof body.instagramHandle === "string" || body.instagramHandle === null) data.instagramHandle = body.instagramHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
  // theme は既定の6種のみ、accentColor は #RRGGBB 形式のみ。
  // 任意の文字列を許すと、プロフィールカードの linear-gradient() 補間経由で
  // CSS インジェクション (url() による他サーバーへの GET = トラッキング) が成立する。
  if (typeof body.theme === "string") {
    if (!isValidThemeId(body.theme)) return NextResponse.json({ error: "テーマが不正です" }, { status: 400 });
    data.theme = body.theme;
  }
  if (typeof body.accentColor === "string") {
    if (!isValidAccentColor(body.accentColor)) return NextResponse.json({ error: "アクセントカラーは #RRGGBB 形式で指定してください" }, { status: 400 });
    data.accentColor = body.accentColor;
  }
  if (typeof body.uiMode === "string" && ["discord", "x", "hybrid"].includes(body.uiMode)) data.uiMode = body.uiMode;
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;
  if (typeof body.hideOnlineStatus === "boolean") data.hideOnlineStatus = body.hideOnlineStatus;
  if (typeof body.status === "string" && ["online", "idle", "dnd"].includes(body.status)) data.status = body.status;
  if (typeof body.customStatus === "string") {
    const v = body.customStatus.trim().slice(0, 100) || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "ステータスに制御文字は使用できません" }, { status: 400 });
    data.customStatus = v;
  }
  if (typeof body.aiPersonaNotes === "string") {
    const v = body.aiPersonaNotes.slice(0, 12000);
    if (!forbiddenControlChars.test(v)) return NextResponse.json({ error: "AI向けデータに制御文字は使用できません" }, { status: 400 });
    data.aiPersonaNotes = v;
  }
  if (typeof body.avatarDecoration === "string" || body.avatarDecoration === null) {
    data.avatarDecoration = isValidDecorationId(body.avatarDecoration) ? body.avatarDecoration : null;
  }
  if (Array.isArray(body.badges)) data.badges = sanitizeBadgeIds(body.badges);
  for (const key of ["notifyLikes", "notifyReposts", "notifyReplies", "notifyMentions", "notifyFollows", "notifyBanner"] as const) {
    if (typeof body[key] === "boolean") data[key] = body[key];
  }
  if (typeof body.sensitiveVisibility === "string" && ["show", "blur", "hide"].includes(body.sensitiveVisibility)) {
    data.sensitiveVisibility = body.sensitiveVisibility;
  }

  const requestedUsername = typeof body.username === "string" ? body.username.trim().toLowerCase() : null;
  const wantsUsernameChange = !!requestedUsername;
  const wantsPasswordChange = !!body.newPassword;

  // パスワード変更は currentPassword の総当たりを防ぐため、1時間に5回まで。
  if (wantsPasswordChange && isRateLimited(`password-change:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "パスワード変更の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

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

  let updated: any;
  try {
    updated = await prisma.user.update({ where: { id: session.user.id }, data });
  } catch (err: any) {
    // 並走する PATCH が先に同じユーザー名を取った場合 (P2002) は 409 にする (500 にしない)。
    if (err?.code === "P2002") {
      return NextResponse.json({ error: "そのユーザー名は既に使われています" }, { status: 409 });
    }
    throw err;
  }
  // パスワード変更時は、他の端末のログインセッションとアカウント切替トークンを
  // すべて無効化する (乗っ取りに気づいて変えても攻撃者のセッションが生き続ける
  // のを防ぐ)。現在のセッションだけは残し、変更直後にログアウトさせない。
  // JWT 自体は 30 日有効だが、session コールバックが LoginSession の存在を
  // 毎回確認するため、削除されたセッションの JWT は API で 401 になる。
  if (body.newPassword) {
    const currentSid = (session.user as any).sid as string | undefined;
    await prisma.$transaction([
      prisma.loginSession.deleteMany({
        where: currentSid
          ? { userId: session.user.id, id: { not: currentSid } }
          : { userId: session.user.id },
      }),
      prisma.accountSwitchToken.deleteMany({ where: { userId: session.user.id } }),
    ]);
  }
  // 在席情報はAPI(DB)を正として、Socket.IOサーバー側へ直接反映する
  if (typeof data.hideOnlineStatus === "boolean" || typeof data.status === "string") {
    pushPresenceSettings(session.user.id, { hidden: data.hideOnlineStatus, status: data.status });
  }
  // パスワードハッシュなどの機密項目をレスポンスに含めない
  const { passwordHash: _ph, ...safeUser } = updated as any;
  return NextResponse.json({ ok: true, user: safeUser });
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // パスワード総当たりを防ぐため、1時間に5回まで。
  if (isRateLimited(`account-delete:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "削除の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const me = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!me) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const ok = await bcrypt.compare(currentPassword, me.passwordHash);
  if (!ok) return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });

  // 他のメンバーがいるサーバーのオーナーは削除できない。サーバーは ownerId が
  // onDelete: Cascade のため、削除するとサーバーごと消えて他メンバーに影響する。
  // 譲渡 (/api/servers/[id]/transfer) かサーバー削除を先に行ってもらう。
  // メンバーが自分だけのサーバーはカスケードで一緒に消えて問題ない。
  const ownedServers = await prisma.server.findMany({
    where: { ownerId: session.user.id },
    select: { id: true, name: true, _count: { select: { members: true } } },
  });
  const blocking = ownedServers.filter((s) => s._count.members > 1);
  if (blocking.length > 0) {
    return NextResponse.json(
      { error: `他のメンバーがいるサーバーのオーナーのため削除できません。先にサーバーを譲渡または削除してください: ${blocking.map((s) => s.name).slice(0, 3).join("、")}` },
      { status: 400 },
    );
  }

  // 自分が作ったグループは作成者を他のメンバーへ譲る (グループ自体は残す)。
  // 譲らないと creatorId が onDelete: Cascade でグループごと消えてしまう。
  // 譲る相手がいないグループはカスケードで一緒に消えて問題ない。
  const createdGroups = await prisma.groupConversation.findMany({
    where: { creatorId: session.user.id },
    select: { id: true },
  });
  const myId = session.user.id;

  await prisma.$transaction(
    async (tx) => {
      for (const g of createdGroups) {
        const next = await tx.groupMember.findFirst({
          where: { conversationId: g.id, userId: { not: myId } },
          orderBy: [{ isAdmin: "desc" }, { joinedAt: "asc" }],
          select: { userId: true },
        });
        if (next) {
          await tx.groupConversation.update({ where: { id: g.id }, data: { creatorId: next.userId } });
        }
      }
      // User への FK がない行はカスケードで消えないため、ここで明示的に掃除する。
      // AccountRecoveryToken はあえて残す: 復旧フロー (/recover) がこの行を鍵に
      // アカウントを再作成するため。消すと復旧が不可能になる。
      await tx.gameResult.deleteMany({ where: { userId: myId } });
      await tx.fighterRating.deleteMany({ where: { userId: myId } });
      await tx.stageSpeaker.deleteMany({ where: { userId: myId } });
      await tx.postMention.deleteMany({ where: { userId: myId } });
      // 投稿・DM・フォロー・通知・セッション等はすべて onDelete: Cascade/SetNull で
      // 連鎖削除される (LoginSession が消えるため、残った JWT も API で 401 になる)。
      await tx.user.delete({ where: { id: myId } });
    },
    { maxWait: 10_000, timeout: 60_000 },
  );

  return NextResponse.json({ ok: true });
}
