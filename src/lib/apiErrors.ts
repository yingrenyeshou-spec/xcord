import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { logger } from "./logger";

export function prismaErrorResponse(error: unknown, context: string) {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    logger.warn(`${context}: prisma known error`, { code: error.code, meta: error.meta });
    if (error.code === "P2002") return NextResponse.json({ error: "既に存在するデータです" }, { status: 409 });
    if (error.code === "P2025") return NextResponse.json({ error: "対象データが見つかりません" }, { status: 404 });
    if (error.code === "P2003") return NextResponse.json({ error: "関連データが見つからないため処理できません" }, { status: 400 });
  } else {
    logger.error(`${context}: unexpected error`, { message: error instanceof Error ? error.message : String(error) });
  }
  return NextResponse.json({ error: "処理に失敗しました。時間をおいて再度お試しください" }, { status: 400 });
}
