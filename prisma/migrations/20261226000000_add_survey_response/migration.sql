-- CreateTable
CREATE TABLE "SurveyResponse" (
    "id" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "trigger" TEXT NOT NULL,
    "sessionLength" TEXT,
    "aiFamiliarity" INTEGER,
    "kioskUsefulness" INTEGER,
    "aiFrequency" TEXT,
    "increasedInterest" TEXT,
    "hasSubscription" BOOLEAN,
    "experienceRating" INTEGER,
    "completedTasks" BOOLEAN,
    "tasksCompleted" INTEGER,
    "usedGuide" BOOLEAN,
    "guideHelpfulness" INTEGER,
    "usedBefore" BOOLEAN,
    "comment" TEXT,

    CONSTRAINT "SurveyResponse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SurveyResponse_submittedAt_idx" ON "SurveyResponse"("submittedAt");
