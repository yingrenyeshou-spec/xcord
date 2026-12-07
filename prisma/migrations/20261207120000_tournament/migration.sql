-- トーナメント「ノリチガ決定トーナメント」用 (2026-12-07 A班)。
-- Tournament / TournamentCandidate / TournamentMatch / TournamentVote を新設。
-- 投票は userId x matchId のユニーク制約で 1人1対戦1票を DB で保証する。
-- 共有の型・検証は src/lib/tournamentTypes.ts (B班/C班)。

-- CreateTable
CREATE TABLE "Tournament" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'collecting',
    "size" INTEGER NOT NULL DEFAULT 8,
    "settings" JSONB NOT NULL,
    "creatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentCandidate" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "className" TEXT NOT NULL,
    "grade" TEXT NOT NULL,
    "note" TEXT,
    "imageUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "nominatorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentMatch" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'main',
    "round" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "candidateAId" TEXT,
    "candidateBId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'upcoming',
    "deadlineAt" TIMESTAMP(3),
    "winnerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentVote" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Tournament_creatorId_createdAt_idx" ON "Tournament"("creatorId", "createdAt");

-- CreateIndex
CREATE INDEX "Tournament_status_createdAt_idx" ON "Tournament"("status", "createdAt");

-- CreateIndex
CREATE INDEX "TournamentCandidate_tournamentId_status_idx" ON "TournamentCandidate"("tournamentId", "status");

-- CreateIndex
CREATE INDEX "TournamentCandidate_tournamentId_className_idx" ON "TournamentCandidate"("tournamentId", "className");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMatch_tournamentId_kind_round_position_key" ON "TournamentMatch"("tournamentId", "kind", "round", "position");

-- CreateIndex
CREATE INDEX "TournamentMatch_tournamentId_status_idx" ON "TournamentMatch"("tournamentId", "status");

-- CreateIndex
CREATE INDEX "TournamentMatch_deadlineAt_idx" ON "TournamentMatch"("deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentVote_userId_matchId_key" ON "TournamentVote"("userId", "matchId");

-- CreateIndex
CREATE INDEX "TournamentVote_matchId_candidateId_idx" ON "TournamentVote"("matchId", "candidateId");

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentCandidate" ADD CONSTRAINT "TournamentCandidate_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentCandidate" ADD CONSTRAINT "TournamentCandidate_nominatorId_fkey" FOREIGN KEY ("nominatorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_candidateAId_fkey" FOREIGN KEY ("candidateAId") REFERENCES "TournamentCandidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_candidateBId_fkey" FOREIGN KEY ("candidateBId") REFERENCES "TournamentCandidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "TournamentCandidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentVote" ADD CONSTRAINT "TournamentVote_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "TournamentMatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentVote" ADD CONSTRAINT "TournamentVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentVote" ADD CONSTRAINT "TournamentVote_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "TournamentCandidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
