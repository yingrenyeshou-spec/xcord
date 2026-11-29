import { NextResponse } from "next/server";
import { pushPresenceSettings } from "@/lib/realtimeNotify";
import bcrypt from "bcryptjs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isValidDecorationId, sanitizeBadgeIds } from "@/lib/badges";
import { isRateLimited } from "@/lib/rateLimit";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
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
      notifyGameHosted: true,
      notifyAnnouncement: true,
      notifyPosts: true,
      notifyFollowRequests: true,
      notifyQuotes: true,
      notifyGroups: true,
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
  // 2026-11-29 連続スイープ 0741 #6: currentPassword / newPassword が
  // 非文字列だと bcrypt.compare / bcrypt.hash が throw して 500 になる。
  // DELETE 側と同じく、文字列でなければ 400 を返す（数値 123456 は
  // String().length で 6 文字と判定されて素通りしていた）。
  if (body.currentPassword !== undefined && typeof body.currentPassword !== "string") {
    return NextResponse.json({ error: "現在のパスワードが正しくありません" }, { status: 400 });
  }
  if (body.newPassword !== undefined && typeof body.newPassword !== "string") {
    return NextResponse.json({ error: "新しいパスワードが正しくありません" }, { status: 400 });
  }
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
    // 2026-11-27 連続スイープ #27: website にも他の項目と同じ制御文字チェックを付ける。
    if (w && !forbiddenControlChars.test(w)) return NextResponse.json({ error: "ウェブサイトに制御文字は使用できません" }, { status: 400 });
    data.website = w ? (w.startsWith("http://") || w.startsWith("https://") ? w : `https://${w}`) : null;
  }
  if (typeof body.birthday === "string" || body.birthday === null) {
    if (body.birthday === null) data.birthday = null;
    else {
      // 2026-11-23 設定班 2341 #5: 存在しない日付・未来日を 400 で拒否する。
      // 従来は NaN チェックだけで、2026-02-30 は 3月2日に繰り上がって保存
      // され、未来日 (2099年など) もそのまま保存されていた。
      const d = new Date(body.birthday);
      if (Number.isNaN(d.getTime())) return NextResponse.json({ error: "誕生日が正しくありません" }, { status: 400 });
      const dateOnly = body.birthday.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (dateOnly) {
        const [, y, m, day] = dateOnly;
        const check = new Date(Date.UTC(Number(y), Number(m) - 1, Number(day)));
        if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() !== Number(m) - 1 || check.getUTCDate() !== Number(day)) {
          return NextResponse.json({ error: "誕生日が正しくありません" }, { status: 400 });
        }
      }
      if (d.getTime() > Date.now()) return NextResponse.json({ error: "誕生日に未来の日付は指定できません" }, { status: 400 });
      data.birthday = d;
    }
  }
  // 2026-11-20 07:41 #1: avatarUrl / bannerUrl は ImageKit (+Giphy) ホスト限定。
  // 任意の外部ホストを許すと、プロフィール・アバターを見る全員のブラウザが
  // 攻撃者サーバーへ GET し、IP・UA・閲覧時刻が漏れる (トラッキングピクセル)。
  // アップロード経路は既に ImageKit 経由のため UI の動線は壊れない。
  // 空文字はクリア (null)。許可外ホストは 400 で拒否する。
  // 2026-11-26 日次 #2: B1以前に保存された任意ホストのアバター／バナーを
  // 持つユーザーが、表示名だけの変更でも 400 で弾かれてプロフィール編集が
  // 全面不能になっていた。未変更の既存値（DBに残っている値そのもの）は
  // allowlist 対象外にする。変更した値だけ従来どおり検証する。
  // （0741 #1 の allowlist 化そのものは維持し、変更時のみ弾く。）
  let currentUrls: { avatarUrl: string | null; bannerUrl: string | null } | null = null;
  const getCurrentUrls = async () => {
    if (!currentUrls) {
      currentUrls = await prisma.user.findUnique({ where: { id: session.user.id }, select: { avatarUrl: true, bannerUrl: true } });
    }
    return currentUrls;
  };
  if (typeof body.avatarUrl === "string") {
    const v = body.avatarUrl.trim().slice(0, 1000);
    if (v === "") data.avatarUrl = null;
    else {
      const cur = await getCurrentUrls();
      if (cur && cur.avatarUrl === v) {
        // 未変更の既存値は通す（書き換えないので data には入れない）。
      } else if (!isAllowedPostImageUrl(v)) return NextResponse.json({ error: "アバター画像はアップロードした画像を指定してください" }, { status: 400 });
      else data.avatarUrl = v;
    }
  }
  if (typeof body.bannerUrl === "string") {
    const v = body.bannerUrl.trim().slice(0, 1000);
    if (v === "") data.bannerUrl = null;
    else {
      const cur = await getCurrentUrls();
      if (cur && cur.bannerUrl === v) {
        // 未変更の既存値は通す（書き換えないので data には入れない）。
      } else if (!isAllowedPostImageUrl(v)) return NextResponse.json({ error: "バナー画像はアップロードした画像を指定してください" }, { status: 400 });
      else data.bannerUrl = v;
    }
  }
  // 2026-11-27 連続スイープ #27: ハンドルにも他の項目と同じ制御文字チェックを付ける。
  if (typeof body.xHandle === "string" || body.xHandle === null) {
    const v = body.xHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "Xハンドルに制御文字は使用できません" }, { status: 400 });
    data.xHandle = v;
  }
  if (typeof body.instagramHandle === "string" || body.instagramHandle === null) {
    const v = body.instagramHandle?.trim().replace(/^@+/, "").slice(0, 50) || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "Instagramハンドルに制御文字は使用できません" }, { status: 400 });
    data.instagramHandle = v;
  }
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
  // 2026-11-28 0741 #5: 不正な enum 値は 400 を返す (従来は無言で
  // 捨てていた。theme は既に同じ扱いで 400 を返す)。
  if (typeof body.uiMode === "string") {
    if (!["discord", "x", "hybrid"].includes(body.uiMode)) return NextResponse.json({ error: "UIモードが不正です" }, { status: 400 });
    data.uiMode = body.uiMode;
  }
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;
  if (typeof body.hideOnlineStatus === "boolean") data.hideOnlineStatus = body.hideOnlineStatus;
  if (typeof body.status === "string") {
    if (!["online", "idle", "dnd"].includes(body.status)) return NextResponse.json({ error: "ステータスが不正です" }, { status: 400 });
    data.status = body.status;
  }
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
    // 2026-11-28 0741 #5: 不正な値は無視する (従来は null を代入して
    // 装備中のデコレーションを消していた)。null は明示の解除として残す。
    if (body.avatarDecoration === null || isValidDecorationId(body.avatarDecoration)) {
      data.avatarDecoration = body.avatarDecoration;
    }
  }
  if (Array.isArray(body.badges)) data.badges = sanitizeBadgeIds(body.badges);
  for (const key of ["notifyLikes", "notifyReposts", "notifyReplies", "notifyMentions", "notifyFollows", "notifyGameHosted", "notifyAnnouncement", "notifyPosts", "notifyFollowRequests", "notifyQuotes", "notifyGroups", "notifyBanner"] as const) {
    if (typeof body[key] === "boolean") data[key] = body[key];
  }
  if (typeof body.sensitiveVisibility === "string") {
    if (!["show", "blur", "hide"].includes(body.sensitiveVisibility)) return NextResponse.json({ error: "表示設定が不正です" }, { status: 400 });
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

  // 2026-11-20 07:41 #4: 公開化する際は、公開化前の isPrivate を覚えておく
  // (更新後に読むと既に false になっているため)。
  let wasPrivate = false;
  if (body.isPrivate === false) {
    const current = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isPrivate: true } });
    wasPrivate = !!current?.isPrivate;
  }

  // 2026-11-27 連続スイープ #12: 空／無効のみのボディでは data が {} になり
  // Prisma の検証エラーで 500 になるため、更新項目が無ければ 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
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
  // 2026-11-22 2341 #1: ユーザー名変更時は未使用の復旧コード行の username も
  // 更新する。更新しないと、発行済みコードが restore 側の username 照合で
  // 401 になり、改名後の復旧ができなくなる。
  if (data.username) {
    await prisma.accountRecoveryToken
      .updateMany({ where: { userId: session.user.id, usedAt: null }, data: { username: data.username } })
      .catch(() => {});
  }
  // 2026-11-22 0741 #3: 改名時に自分の bio・自分へのメンションがある投稿本文・
  // 自分の保存済み検索の `@旧名` / `from:旧名` を新名へ置換する。
  // 置換しないと過去投稿・bio のメンションが 404 リンクになり、
  // `from:旧名` の保存済み検索が 0 件を返す。失敗しても改名自体は
  // 成功しているため、ここは best-effort（エラーは握りつぶす）。
  if (data.username && me?.username && me.username !== data.username) {
    const oldName = String(me.username);
    const newName = String(data.username);
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // `@旧名` の直後がユーザー名文字でない場合だけ置換（@旧名2 への誤置換を防ぐ）。
    const replaceMention = (text: string) =>
      text.replace(new RegExp(`@${escapeRegExp(oldName)}(?![a-zA-Z0-9_])`, "gi"), `@${newName}`);
    try {
      const cur = await prisma.user.findUnique({ where: { id: session.user.id }, select: { bio: true } });
      if (cur?.bio) {
        const nextBio = replaceMention(cur.bio);
        if (nextBio !== cur.bio) {
          await prisma.user.update({ where: { id: session.user.id }, data: { bio: nextBio } });
        }
      }
      const mentions = await prisma.postMention.findMany({
        where: { userId: session.user.id },
        select: { postId: true },
      });
      const mentionedPostIds = Array.from(new Set(mentions.map((m) => m.postId)));
      for (const postId of mentionedPostIds) {
        const p = await prisma.post.findUnique({ where: { id: postId }, select: { content: true } });
        if (!p?.content) continue;
        const nextContent = replaceMention(p.content);
        if (nextContent !== p.content) {
          await prisma.post.update({ where: { id: postId }, data: { content: nextContent } });
        }
      }
      const searches = await prisma.savedSearch.findMany({
        where: { userId: session.user.id },
        select: { id: true, query: true },
      });
      for (const s of searches) {
        const nextQuery = s.query.replace(
          new RegExp(`from:${escapeRegExp(oldName)}(?![a-zA-Z0-9_])`, "gi"),
          `from:${newName}`
        );
        if (nextQuery !== s.query) {
          await prisma.savedSearch.update({ where: { id: s.id }, data: { query: nextQuery } });
        }
      }
    } catch {
      // 改名自体は成功しているため握りつぶす
    }
  }
  // 2026-11-20 07:41 #4: 鍵解除 (公開化) したら、残っているフォロー申請を
  // 全て承認する (Follow 化して申請行を消す)。公開後に「申請中」が残ると、
  // 申請者・オーナー双方に stale な表示が残り、承認操作が無意味な
  // 「フォローが承認された」通知を生む。通知は送らない
  // (公開化という本人の操作による一括承認のため)。
  if (body.isPrivate === false && wasPrivate) {
    // 2026-11-22 2341 #5: pending の読み取りも同じトランザクション内で
    // 行い、deleteMany はフォロー化した ID のみに限定する。従来は
    // findMany (トランザクション外) と deleteMany (その時点の全件) の
    // 間に届いた申請が、フォロー化されずに消えていた。
    await prisma.$transaction(async (tx) => {
      const pendings = await tx.followRequest.findMany({
        where: { targetId: session.user.id, status: "pending" },
        select: { id: true, requesterId: true },
      });
      if (pendings.length === 0) return;
      await tx.follow.createMany({
        data: pendings.map((p) => ({ followerId: p.requesterId, followingId: session.user.id })),
        skipDuplicates: true,
      });
      await tx.followRequest.deleteMany({ where: { id: { in: pendings.map((p) => p.id) } } });
    });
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
      // 2026-11-20 07:41 #7: 自分が唯一の管理者のグループ (作成者でないものも
      // 含む) は、最も古い残存メンバーを管理者に昇格させる。昇格させないと
      // 管理者 0 人になり、招待・キック等の管理操作が誰にもできなくなる。
      const adminGroups = await tx.groupMember.findMany({
        where: { userId: myId, isAdmin: true },
        select: { conversationId: true },
      });
      for (const g of adminGroups) {
        const otherAdmin = await tx.groupMember.findFirst({
          where: { conversationId: g.conversationId, userId: { not: myId }, isAdmin: true },
          select: { id: true },
        });
        if (otherAdmin) continue;
        const oldest = await tx.groupMember.findFirst({
          where: { conversationId: g.conversationId, userId: { not: myId } },
          orderBy: { joinedAt: "asc" },
          select: { id: true },
        });
        if (oldest) {
          await tx.groupMember.update({ where: { id: oldest.id }, data: { isAdmin: true } });
        }
      }
      // User への FK がない行はカスケードで消えないため、ここで明示的に掃除する。
      // AccountRecoveryToken はあえて残す: 復旧フロー (/recover) がこの行を鍵に
      // アカウントを再作成するため。消すと復旧が不可能になる。
      await tx.gameResult.deleteMany({ where: { userId: myId } });
      await tx.gameProgress.deleteMany({ where: { userId: myId } });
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
