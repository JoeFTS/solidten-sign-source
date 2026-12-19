-- AlterTable
ALTER TABLE "AgentToken" ADD COLUMN     "oauthClientId" TEXT,
ADD COLUMN     "oauthClientName" TEXT;

-- CreateTable
CREATE TABLE "AgentOAuthClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "tokenEndpointAuthMethod" TEXT NOT NULL DEFAULT 'none',
    "clientSecretHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "AgentOAuthClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentOAuthCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "teamId" INTEGER NOT NULL,
    "scopes" TEXT[],
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "agentTokenId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentOAuthCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentOAuthToken" (
    "id" TEXT NOT NULL,
    "agentTokenId" INTEGER NOT NULL,
    "clientId" TEXT NOT NULL,
    "accessTokenHash" TEXT NOT NULL,
    "accessExpiresAt" TIMESTAMP(3) NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "refreshExpiresAt" TIMESTAMP(3) NOT NULL,
    "replacedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentOAuthToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentOAuthClient_lastUsedAt_createdAt_idx" ON "AgentOAuthClient"("lastUsedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentOAuthCode_codeHash_key" ON "AgentOAuthCode"("codeHash");

-- CreateIndex
CREATE INDEX "AgentOAuthCode_expiresAt_idx" ON "AgentOAuthCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentOAuthToken_accessTokenHash_key" ON "AgentOAuthToken"("accessTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "AgentOAuthToken_refreshTokenHash_key" ON "AgentOAuthToken"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "AgentOAuthToken_agentTokenId_idx" ON "AgentOAuthToken"("agentTokenId");

-- AddForeignKey
ALTER TABLE "AgentOAuthCode" ADD CONSTRAINT "AgentOAuthCode_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AgentOAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentOAuthToken" ADD CONSTRAINT "AgentOAuthToken_agentTokenId_fkey" FOREIGN KEY ("agentTokenId") REFERENCES "AgentToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;
