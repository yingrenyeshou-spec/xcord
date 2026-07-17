import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { prisma } from "./prisma";

export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 30 }, // 30日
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
        const user = await prisma.user.findUnique({
          where: { username: credentials.username.toLowerCase() },
        });
        if (!user) return null;
        const ok = await bcrypt.compare(credentials.password, user.passwordHash);
        if (!ok) return null;
        const userAgent = (req as any)?.headers?.["user-agent"] || null;
        return {
          id: user.id,
          name: user.username,
          email: null,
          image: user.avatarUrl,
          isAdmin: user.isAdmin,
          userAgent,
        } as any;
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as any).id;
        token.isAdmin = (user as any).isAdmin;
        // 新規ログイン: ログイン端末の一覧に記録し、この端末専用のセッションIDを発行する
        const sid = randomUUID();
        token.sid = sid;
        await prisma.loginSession.create({
          data: { id: sid, userId: (user as any).id, userAgent: (user as any).userAgent || null },
        }).catch(() => {});
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const sid = token.sid as string | undefined;
        if (sid) {
          const stillValid = await prisma.loginSession.findUnique({ where: { id: sid } }).catch(() => null);
          if (!stillValid) {
            // 「ログイン端末の一覧」からこのセッションが削除された(=リモートログアウトされた)場合、未ログイン扱いにする
            return { ...session, user: undefined } as any;
          }
        }
        (session.user as any).id = token.id;
        (session.user as any).isAdmin = token.isAdmin;
        (session.user as any).sid = sid;
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
