-- CreateTable
CREATE TABLE "GuestVideo" (
    "jti" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuestVideo_pkey" PRIMARY KEY ("jti","slot")
);
