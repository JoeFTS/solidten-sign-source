-- CreateTable
CREATE TABLE "ConfidentialLinkRequest" (
    "id" TEXT NOT NULL,
    "requestGroupId" TEXT NOT NULL,
    "recipientId" INTEGER NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "approverUserId" INTEGER NOT NULL,
    "approvalTokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedByUserId" INTEGER,

    CONSTRAINT "ConfidentialLinkRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConfidentialLinkRequest_approvalTokenHash_key" ON "ConfidentialLinkRequest"("approvalTokenHash");

-- CreateIndex
CREATE INDEX "ConfidentialLinkRequest_recipientId_expiresAt_idx" ON "ConfidentialLinkRequest"("recipientId", "expiresAt");

-- CreateIndex
CREATE INDEX "ConfidentialLinkRequest_requestGroupId_idx" ON "ConfidentialLinkRequest"("requestGroupId");

-- CreateIndex
CREATE INDEX "ConfidentialLinkRequest_envelopeId_idx" ON "ConfidentialLinkRequest"("envelopeId");

-- AddForeignKey
ALTER TABLE "ConfidentialLinkRequest" ADD CONSTRAINT "ConfidentialLinkRequest_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "Recipient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
