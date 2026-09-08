ALTER TABLE "User"
ADD COLUMN "xHandle" TEXT,
ADD COLUMN "instagramHandle" TEXT,
ADD COLUMN "onboardingDone" BOOLEAN NOT NULL DEFAULT true;
