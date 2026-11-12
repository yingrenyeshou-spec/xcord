// P0-8: ヘルスチェックは DB 到達も確認する。従来の { status: "ok" } だけでは
// Render のヘルスチェックが「DB に繋がらないのに起動済み」と誤判定した。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    return NextResponse.json(
      { status: "error", db: "unreachable", time: new Date().toISOString() },
      { status: 503 },
    );
  }
  return NextResponse.json({ status: "ok", db: "ok", time: new Date().toISOString() });
}
