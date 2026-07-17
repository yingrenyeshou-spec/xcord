import NextAuth from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name: string;
      image?: string | null;
      isAdmin: boolean;
      isVerified: boolean;
      sid?: string;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    isAdmin: boolean;
    isVerified: boolean;
    sid?: string;
  }
}
