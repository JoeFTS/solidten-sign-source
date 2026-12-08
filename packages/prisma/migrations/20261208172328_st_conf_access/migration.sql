-- CreateTable
CREATE TABLE "ConfidentialAccessCode" (
    "recipientId" INTEGER NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConfidentialAccessCode_pkey" PRIMARY KEY ("recipientId")
);

-- CreateIndex
CREATE INDEX "ConfidentialAccessCode_envelopeId_idx" ON "ConfidentialAccessCode"("envelopeId");
