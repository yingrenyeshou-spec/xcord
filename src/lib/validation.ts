import { z } from "zod";

const forbiddenControlChars = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/u;
const safeText = (max: number) =>
  z.string().trim().min(1).max(max).regex(forbiddenControlChars, "制御文字は使用できません");

export const usernameSchema = z.string().trim().min(3).max(24).regex(/^[a-z0-9_]+$/i);
export const passwordSchema = z.string().min(8).max(128);
export const bioSchema = z.string().trim().max(160).regex(forbiddenControlChars).optional().nullable();
export const groupNameSchema = safeText(50);
export const titleSchema = safeText(120);
export const contentSchema = safeText(500);
export const commentSchema = safeText(500);
export const dmSchema = safeText(2000);
export const imageUrlSchema = z.string().url().max(2048).refine((url) => /^https?:\/\//i.test(url));
export const imageUrlsSchema = z.array(imageUrlSchema).max(4).default([]);

export const postCreateSchema = z.object({
  content: z.string().trim().max(500).regex(forbiddenControlChars).default(""),
  // AI Studio回答カード用の全文。一般投稿の本文とは別に保存する。
  aiAnswer: z.string().trim().min(1).max(8000).regex(forbiddenControlChars).optional().nullable(),
  images: imageUrlsSchema,
  imageUrl: imageUrlSchema.optional().nullable(),
  quotePostId: z.string().cuid().optional().nullable(),
  quoteMode: z.enum(["normal", "image-only", "none"]).default("normal"),
  isAnnouncement: z.boolean().optional(),
  visibility: z.string().optional(),
  consumeDraftId: z.string().cuid().optional().nullable(),
  parentId: z.string().cuid().optional().nullable(),
  poll: z
    .object({
      question: safeText(140),
      options: z.array(safeText(60)).min(2).max(4),
      durationHours: z.number().int().min(1).max(168).default(24),
      multiSelect: z.boolean().default(false),
    })
    .optional()
    .nullable(),
});

export const storyCreateSchema = z.object({
  mediaUrl: imageUrlSchema.optional().nullable(),
  mediaType: z.enum(["image", "video"]).default("image"),
  caption: z.string().trim().max(200).regex(forbiddenControlChars).optional().nullable(),
  // テキストストーリーの既定グラデーションは40文字を超えるため、
  // 長さだけで弾かず、安全なhexカラーのlinear-gradient形式に限定する。
  bgColor: z.string().trim().max(160).regex(/^linear-gradient\(135deg,(?:#[0-9a-fA-F]{6},){1,3}#[0-9a-fA-F]{6}\)$/).optional().nullable(),
  visibility: z.enum(["public", "followers", "close"]).default("public"),
});

export const noteCreateSchema = z.object({
  text: safeText(60),
  visibility: z.enum(["followers", "close"]).default("followers"),
});

export const dmCreateSchema = z.object({
  content: z.string().trim().max(2000).regex(forbiddenControlChars).default(""),
  images: imageUrlsSchema,
  imageUrl: imageUrlSchema.optional().nullable(),
  replyToId: z.string().cuid().optional().nullable(),
});
