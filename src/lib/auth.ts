import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { prisma } from "./prisma";
import { isRateLimited } from "./rateLimit";
import { getClientIp } from "./clientIp";
import { syncMutualFollowFriendships } from "./friends";

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 30 },
  pages: { signIn: "/login" },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        username: { label: "ユーザー名", type: "text" },
        password: { label: "パスワード", type: "password" },
      },
      async authorize(credentials, req) {
        if (!credentials?.username || !credentials?.password) return null;
        const ip = getClientIp((req as any)?.headers);
        const username = credentials.username.toLowerCase();
        // 2026-11-29 日次 #2: レート制限時は専用エラーを投げる。
        // next-auth は authorize の throw を /error?error=<message> への
        // 401 リダイレクトにし、redirect:false の signIn は res.error に
        // その文言を返す (LoginForm で「試行回数が多すぎます」と出し分ける)。
        if (isRateLimited(`login:ip:${ip}`, 10, 60_000) || isRateLimited(`login:user:${username}`, 5, 60_000)) {
          throw new Error("RATE_LIMITED");
        }
        // DBダウン時は findUnique が投げる。NextAuth に投げると 500 になり
        // ログイン画面が落ちるため、ここでは null を返して通常の
        // 「ログインできませんでした」扱いにする。JWT セッション保持者は
        // DBダウン中もログイン状態が維持される(別経路)。
        let user: { id: string; username: string; passwordHash: string; avatarUrl: string | null; isAdmin: boolean; isVerified: boolean } | null;
        try {
          user = await prisma.user.findUnique({
            where: { username },
          });
          if (!user) return null;
          const ok = await bcrypt.compare(credentials.password, user.passwordHash);
          if (!ok) return null;
        } catch (err) {
          console.error("[auth] authorize failed (likely DB unreachable); failing login cleanly", err instanceof Error ? err.message : String(err));
          return null;
        }
        const userAgent = (req as any)?.headers?.["user-agent"] || null;
        const cookieHeader = String((req as any)?.headers?.cookie || "");
        const deviceCookie = cookieHeader.split(";").map((v: string) => v.trim()).find((v: string) => v.startsWith("xcord.device="));
        // 壊れた Cookie (不正な % エスケープ) だと decodeURIComponent が URIError を
        // 投げてログイン自体が失敗するため、失敗時は deviceId を null にする。
        let deviceId: string | null = null;
        if (deviceCookie) {
          try {
            deviceId = decodeURIComponent(deviceCookie.slice("xcord.device=".length));
          } catch {
            deviceId = null;
          }
        }
        return {
          id: user.id,
          name: user.username,
          email: null,
          image: user.avatarUrl,
          isAdmin: user.isAdmin,
          isVerified: user.isVerified,
          userAgent,
          deviceId,
        } as any;
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as any).id;
        token.isAdmin = (user as any).isAdmin;
        token.isVerified = (user as any).isVerified;
        // ログイン時に1回だけ相互フォローを同期する（NextAuth は user を初回サインイン時のみ渡す）。
        // GET /api/me の30秒ポーリングで毎回同期していたのをここへ移した。同期に失敗してもログインは止めない。
        await syncMutualFollowFriendships((user as any).id).catch(() => {});
        const sid = randomUUID();
        token.sid = sid;
        const deviceId = (user as any).deviceId || null;
        if (deviceId) {
          const existing = await prisma.loginSession.findUnique({ where: { userId_deviceId: { userId: (user as any).id, deviceId } } }).catch(() => null);
          if (existing) {
            token.sid = existing.id;
            await prisma.loginSession.update({ where: { id: existing.id }, data: { userAgent: (user as any).userAgent || existing.userAgent || null, lastSeenAt: new Date() } }).catch(() => {});
          } else {
            await prisma.loginSession.create({ data: { id: sid, userId: (user as any).id, deviceId, userAgent: (user as any).userAgent || null } }).catch(() => {});
          }
        } else {
          await prisma.loginSession.create({ data: { id: sid, userId: (user as any).id, userAgent: (user as any).userAgent || null } }).catch(() => {});
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const sid = token.sid as string | undefined;
        if (sid) {
          // 2026-11-29 日次 #1: DB到達不能 (throw) と行なし (失効済み) を区別する。
          // findUnique が throw したとき catch で null 扱いにすると、全セッションが
          // 無効判定になり、DB障害中にログイン済み全員が /login へ飛ばされる。
          // throw 時はセッションを維持する (fail open。JWT 自体は有効なため)。
          // 2026-11-29 日次 #6: lastSeenAt は前回更新から 5 分以上経っている
          // ときだけ更新する (ページ遷移のたびの書き込みをやめる)。
          const stillValid = await prisma.loginSession.findUnique({ where: { id: sid } }).catch(() => undefined);
          if (stillValid === undefined) {
            // DB到達不能: セッションを維持し、lastSeenAt の更新はしない。
          } else if (stillValid) {
            if (Date.now() - new Date(stillValid.lastSeenAt).getTime() >= 5 * 60 * 1000) {
              await prisma.loginSession.update({ where: { id: sid }, data: { lastSeenAt: new Date() } }).catch(() => {});
            }
          } else {
            return { ...session, user: undefined } as any;
          }
        }
        (session.user as any).id = token.id;
        (session.user as any).isAdmin = token.isAdmin;
        (session.user as any).isVerified = !!token.isVerified;
        (session.user as any).sid = sid;
      }
      return session;
    },
  },
  cookies: {
    sessionToken: {
      name: `${process.env.NODE_ENV === "production" ? "__Secure-" : ""}next-auth.session-token`,
      options: { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production" },
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
