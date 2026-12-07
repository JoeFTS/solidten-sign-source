SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "OrganisationGlobalSettings" ADD COLUMN     "stEmailMessage" TEXT,
ADD COLUMN     "stEmailSubject" TEXT;

-- AlterTable
ALTER TABLE "TeamGlobalSettings" ADD COLUMN     "stEmailMessage" TEXT,
ADD COLUMN     "stEmailSubject" TEXT;
