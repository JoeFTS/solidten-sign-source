import { prisma } from '@documenso/prisma';
import { UserSecurityAuditLogType } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { logger } from '../../utils/logger';

export type AdminResetTwoFactorOptions = {
  userId: number;
  adminUserId: number;
  requestMetadata: RequestMetadata;
};

/**
 * Solid Ten Sign: an admin reset of a user's second factor also ends every session of that user,
 * so a session that was signed in with the old factor cannot outlive it.
 *
 * The user's security log gets AUTH_2FA_DISABLE plus one SESSION_REVOKED per ended session, with
 * the admin's IP and user agent. That table has no actor column, so the admin's user id goes to
 * the structured log line only.
 */
export const adminResetTwoFactor = async ({ userId, adminUserId, requestMetadata }: AdminResetTwoFactorOptions) => {
  const { endedSessionCount } = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({
      where: { id: userId },
      select: { id: true },
    });

    if (!user) {
      throw new AppError(AppErrorCode.NOT_FOUND, { message: 'User not found' });
    }

    await tx.user.update({
      where: { id: user.id },
      data: {
        twoFactorEnabled: false,
        twoFactorBackupCodes: null,
        twoFactorSecret: null,
      },
    });

    const { count } = await tx.session.deleteMany({
      where: { userId: user.id },
    });

    const auditEntry = {
      userId: user.id,
      ipAddress: requestMetadata.ipAddress,
      userAgent: requestMetadata.userAgent,
    };

    await tx.userSecurityAuditLog.createMany({
      data: [
        { ...auditEntry, type: UserSecurityAuditLogType.AUTH_2FA_DISABLE },
        ...Array.from({ length: count }, () => ({ ...auditEntry, type: UserSecurityAuditLogType.SESSION_REVOKED })),
      ],
    });

    return { endedSessionCount: count };
  });

  logger.info({
    event: 'admin.user.two_factor_reset',
    adminUserId,
    targetUserId: userId,
    endedSessionCount,
  });

  return { endedSessionCount };
};
