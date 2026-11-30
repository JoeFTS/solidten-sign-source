import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../errors/app-error';
import { DECLINE_REASON_MAX_LENGTH } from '../../utils/signer-input-limits';
import { rejectRecipientUnderLock } from './envelope-transition-lock';

describe('A2-3: every decline route refuses a reason over the limit before writing', () => {
  it('refuses a 1 MB reason and writes nothing', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      recipient: { updateMany, findUniqueOrThrow: vi.fn(async () => ({ id: 1 })) },
    } as unknown as Parameters<typeof rejectRecipientUnderLock>[0];

    await expect(
      rejectRecipientUnderLock(tx, { recipientId: 1, token: 't', reason: 'x'.repeat(1_000_000) }),
    ).rejects.toBeInstanceOf(AppError);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('writes a reason at the limit', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      recipient: { updateMany, findUniqueOrThrow: vi.fn(async () => ({ id: 1 })) },
    } as unknown as Parameters<typeof rejectRecipientUnderLock>[0];

    await rejectRecipientUnderLock(tx, { recipientId: 1, token: 't', reason: 'x'.repeat(DECLINE_REASON_MAX_LENGTH) });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });
});
