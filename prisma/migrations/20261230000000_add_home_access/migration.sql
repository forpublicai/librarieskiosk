-- AlterTable
ALTER TABLE "User" ADD COLUMN "cardHash" TEXT;

-- AlterTable
ALTER TABLE "ActiveSession" ADD COLUMN "remote" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "expiresAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SignInAttempt" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "resetAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SignInAttempt_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_cardHash_key" ON "User"("cardHash");

-- CreateIndex
CREATE INDEX "SignInAttempt_resetAt_idx" ON "SignInAttempt"("resetAt");
