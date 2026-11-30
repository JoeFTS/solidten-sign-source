import { sql } from '@documenso/prisma';
import type { DB } from '@documenso/prisma/generated/types';
import { DocumentStatus, EnvelopeType } from '@prisma/client';
import type { Expression, ExpressionBuilder, SqlBool } from 'kysely';

/**
 * Solid Ten (A2-8): the team-email recipient branch of a team envelope list.
 *
 * An envelope that names the team email as a recipient is visible to the team only when the
 * mailbox owner's own inbox would show it: a DOCUMENT (never a TEMPLATE) that was sent (never a
 * DRAFT), where the recipient row for the team email was not hidden or deleted by its owner.
 * Another organisation's unsent drafts and its templates never reach the team.
 */
export const teamEmailInboxBranch = (eb: ExpressionBuilder<DB, 'Envelope'>, teamEmail: string): Expression<SqlBool> =>
  eb.and([
    eb('Envelope.type', '=', sql.lit(EnvelopeType.DOCUMENT)),
    eb('Envelope.status', '!=', sql.lit(DocumentStatus.DRAFT)),
    eb.exists(
      eb
        .selectFrom('Recipient')
        .whereRef('Recipient.envelopeId', '=', 'Envelope.id')
        .where('Recipient.email', '=', teamEmail)
        .where('Recipient.documentDeletedAt', 'is', null)
        .select(sql.lit(1).as('one')),
    ),
  ]);
