-- Post.pinnedReplyAt (schema.prisma:229) had no migration; the new deploy generates a client that selects it.
ALTER TABLE "Post" ADD COLUMN "pinnedReplyAt" TIMESTAMP(3);
