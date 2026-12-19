import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import type { DocumentAuditLog, DocumentMeta, Field, Recipient } from '@prisma/client';
import { RecipientRole } from '@prisma/client';
import { isDeepEqual, unique } from 'remeda';
import { match } from 'ts-pattern';

import type {
  TDocumentAuditLog,
  TDocumentAuditLogContentDiffSchema,
  TDocumentAuditLogDocumentMetaDiffSchema,
  TDocumentAuditLogFieldDiffSchema,
  TDocumentAuditLogRecipientDiffSchema,
} from '../types/document-audit-logs';
import {
  CONTENT_DIFF_TYPE,
  DOCUMENT_AUDIT_LOG_TYPE,
  DOCUMENT_META_DIFF_TYPE,
  FIELD_DIFF_TYPE,
  RECIPIENT_DIFF_TYPE,
  ZDocumentAuditLogBaseSchema,
  ZDocumentAuditLogSchema,
  ZDocumentAuditLogTypeSchema,
} from '../types/document-audit-logs';
import { ZRecipientAuthOptionsSchema } from '../types/document-auth';
import type { TEnvelopeContentMeta } from '../types/envelope-content-meta';
import { readAgentAuditInfo } from '../universal/agent-audit-context';
import type { ApiRequestMetadata, RequestMetadata } from '../universal/extract-request-metadata';
import { formatInPersonHostSuffix } from './in-person-audit';
import { formatScheduledSendTime } from './scheduled-send';
import { formatSignerTimeZoneSuffix } from './signer-time-zone';

type CreateDocumentAuditLogDataOptions<T = TDocumentAuditLog['type']> = {
  envelopeId: string;
  type: T;
  data: Extract<TDocumentAuditLog, { type: T }>['data'];
  user?: { email?: string | null; id?: number | null; name?: string | null } | null;
  requestMetadata?: RequestMetadata;
  metadata?: ApiRequestMetadata;
};

export type CreateDocumentAuditLogDataResponse = Pick<
  DocumentAuditLog,
  'type' | 'ipAddress' | 'userAgent' | 'email' | 'userId' | 'name' | 'envelopeId'
> & {
  data: TDocumentAuditLog['data'];
  // Solid Ten Sign: present only when an agent performed the action.
  agentTokenId?: number;
  agentName?: string;
};

export const createDocumentAuditLogData = <T extends TDocumentAuditLog['type']>({
  envelopeId,
  type,
  data,
  user,
  requestMetadata,
  metadata,
}: CreateDocumentAuditLogDataOptions<T>): CreateDocumentAuditLogDataResponse => {
  let userId: number | null = metadata?.auditUser?.id || null;
  let email: string | null = metadata?.auditUser?.email || null;
  let name: string | null = metadata?.auditUser?.name || null;

  // Prioritize explicit user parameter over metadata audit user.
  if (user) {
    userId = user.id || null;
    email = user.email || null;
    name = user.name || null;
  }

  const ipAddress = metadata?.requestMetadata.ipAddress ?? requestMetadata?.ipAddress ?? null;
  const userAgent = metadata?.requestMetadata.userAgent ?? requestMetadata?.userAgent ?? null;

  return {
    type,
    data,
    envelopeId,
    userId,
    email,
    name,
    userAgent,
    ipAddress,
    // Solid Ten Sign: every row an agent request writes names the agent and its token.
    ...(readAgentAuditInfo() ?? {}),
  };
};

/**
 * Parse a raw document audit log from Prisma, to a typed audit log.
 *
 * @param auditLog raw audit log from Prisma.
 */
export const parseDocumentAuditLogData = (auditLog: DocumentAuditLog): TDocumentAuditLog => {
  const data = ZDocumentAuditLogSchema.safeParse(auditLog);

  if (data.success) {
    return data.data;
  }

  // Solid Ten Sign: an entry of a type this build does not know (written by a newer build, before a rollback)
  // must not fail the whole audit log, its PDF or the seal. It is shown as a plain line instead.
  // A known type that fails is damaged data, not a newer build: that still stops, loudly.
  const isKnownType = ZDocumentAuditLogTypeSchema.safeParse(auditLog.type).success;
  const base = ZDocumentAuditLogBaseSchema.safeParse(auditLog);

  if (isKnownType || !base.success) {
    console.error(data.error);
    throw new Error('Migration required');
  }

  console.warn(`Audit log entry ${auditLog.id} of type ${String(auditLog.type)} is not readable by this build`);

  return {
    ...base.data,
    type: DOCUMENT_AUDIT_LOG_TYPE.ST_UNRECOGNISED_EVENT,
    data: { storedType: String(auditLog.type) },
  };
};

type PartialRecipient = Pick<Recipient, 'email' | 'name' | 'role' | 'authOptions'>;

export const diffRecipientChanges = (
  oldRecipient: PartialRecipient,
  newRecipient: PartialRecipient,
): TDocumentAuditLogRecipientDiffSchema[] => {
  const diffs: TDocumentAuditLogRecipientDiffSchema[] = [];

  const oldAuthOptions = ZRecipientAuthOptionsSchema.parse(oldRecipient.authOptions);
  const oldAccessAuth = oldAuthOptions.accessAuth;
  const oldActionAuth = oldAuthOptions.actionAuth;

  const newAuthOptions = ZRecipientAuthOptionsSchema.parse(newRecipient.authOptions);
  const newAccessAuth = newAuthOptions?.accessAuth === undefined ? oldAccessAuth : newAuthOptions.accessAuth;
  const newActionAuth = newAuthOptions?.actionAuth === undefined ? oldActionAuth : newAuthOptions.actionAuth;

  if (!isDeepEqual(oldAccessAuth, newAccessAuth)) {
    diffs.push({
      type: RECIPIENT_DIFF_TYPE.ACCESS_AUTH,
      from: oldAccessAuth ?? '',
      to: newAccessAuth ?? '',
    });
  }

  if (!isDeepEqual(oldActionAuth, newActionAuth)) {
    diffs.push({
      type: RECIPIENT_DIFF_TYPE.ACTION_AUTH,
      from: oldActionAuth ?? '',
      to: newActionAuth ?? '',
    });
  }

  if (oldRecipient.email !== newRecipient.email) {
    diffs.push({
      type: RECIPIENT_DIFF_TYPE.EMAIL,
      from: oldRecipient.email,
      to: newRecipient.email,
    });
  }

  if (oldRecipient.role !== newRecipient.role) {
    diffs.push({
      type: RECIPIENT_DIFF_TYPE.ROLE,
      from: oldRecipient.role,
      to: newRecipient.role,
    });
  }

  if (oldRecipient.name !== newRecipient.name) {
    diffs.push({
      type: RECIPIENT_DIFF_TYPE.NAME,
      from: oldRecipient.name,
      to: newRecipient.name,
    });
  }

  return diffs;
};

const toContentDiffValue = (value: unknown) => {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  return JSON.stringify(value);
};

type ContentDiffSource = {
  contentMeta: TEnvelopeContentMeta;
  dataContentId?: string | null;
};

export const diffContentChanges = (
  oldContent: ContentDiffSource,
  newContent: ContentDiffSource,
): TDocumentAuditLogContentDiffSchema[] => {
  const diffs: TDocumentAuditLogContentDiffSchema[] = [];

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const oldValues = oldContent.contentMeta as unknown as Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const newValues = newContent.contentMeta as unknown as Record<string, unknown>;

  // Sorted so a given change always produces the same record.
  const propertyKeys = unique([...Object.keys(oldValues), ...Object.keys(newValues)]).sort();

  for (const key of propertyKeys) {
    const fromValue = toContentDiffValue(oldValues[key]);
    const toValue = toContentDiffValue(newValues[key]);

    if (fromValue !== toValue) {
      diffs.push({ type: CONTENT_DIFF_TYPE.PROPERTY, key, from: fromValue, to: toValue });
    }
  }

  const fromDataContentId = oldContent.dataContentId ?? null;
  const toDataContentId = newContent.dataContentId ?? null;

  if (fromDataContentId !== toDataContentId) {
    diffs.push({
      type: CONTENT_DIFF_TYPE.PROPERTY,
      key: 'dataContentId',
      from: fromDataContentId,
      to: toDataContentId,
    });
  }

  return diffs;
};

export const diffFieldChanges = (oldField: Field, newField: Field): TDocumentAuditLogFieldDiffSchema[] => {
  const diffs: TDocumentAuditLogFieldDiffSchema[] = [];

  if (
    oldField.page !== newField.page ||
    !oldField.positionX.equals(newField.positionX) ||
    !oldField.positionY.equals(newField.positionY)
  ) {
    diffs.push({
      type: FIELD_DIFF_TYPE.POSITION,
      from: {
        page: oldField.page,
        positionX: oldField.positionX.toNumber(),
        positionY: oldField.positionY.toNumber(),
      },
      to: {
        page: newField.page,
        positionX: newField.positionX.toNumber(),
        positionY: newField.positionY.toNumber(),
      },
    });
  }

  if (!oldField.width.equals(newField.width) || !oldField.height.equals(newField.height)) {
    diffs.push({
      type: FIELD_DIFF_TYPE.DIMENSION,
      from: {
        width: oldField.width.toNumber(),
        height: oldField.height.toNumber(),
      },
      to: {
        width: newField.width.toNumber(),
        height: newField.height.toNumber(),
      },
    });
  }

  return diffs;
};

export const diffDocumentMetaChanges = (
  oldData: Partial<DocumentMeta> = {},
  newData: DocumentMeta,
): TDocumentAuditLogDocumentMetaDiffSchema[] => {
  const diffs: TDocumentAuditLogDocumentMetaDiffSchema[] = [];

  const oldDateFormat = oldData?.dateFormat ?? '';
  const oldMessage = oldData?.message ?? '';
  const oldSubject = oldData?.subject ?? '';
  const oldTimezone = oldData?.timezone ?? '';
  const oldRedirectUrl = oldData?.redirectUrl ?? '';
  const oldEmailId = oldData?.emailId || null;
  const oldEmailReplyTo = oldData?.emailReplyTo || null;
  const oldEmailSettings = oldData?.emailSettings || null;

  const newDateFormat = newData?.dateFormat ?? '';
  const newMessage = newData?.message ?? '';
  const newSubject = newData?.subject ?? '';
  const newTimezone = newData?.timezone ?? '';
  const newRedirectUrl = newData?.redirectUrl ?? '';
  const newEmailId = newData?.emailId || null;
  const newEmailReplyTo = newData?.emailReplyTo || null;
  const newEmailSettings = newData?.emailSettings || null;

  if (oldDateFormat !== newDateFormat) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.DATE_FORMAT,
      from: oldData?.dateFormat ?? '',
      to: newData.dateFormat,
    });
  }

  if (oldMessage !== newMessage) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.MESSAGE,
      from: oldMessage,
      to: newMessage,
    });
  }

  if (oldSubject !== newSubject) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.SUBJECT,
      from: oldSubject,
      to: newSubject,
    });
  }

  if (oldTimezone !== newTimezone) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.TIMEZONE,
      from: oldTimezone,
      to: newTimezone,
    });
  }

  if (oldRedirectUrl !== newRedirectUrl) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.REDIRECT_URL,
      from: oldRedirectUrl,
      to: newRedirectUrl,
    });
  }

  if (oldEmailId !== newEmailId) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.EMAIL_ID,
      from: oldEmailId,
      to: newEmailId,
    });
  }

  if (oldEmailReplyTo !== newEmailReplyTo) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.EMAIL_REPLY_TO,
      from: oldEmailReplyTo,
      to: newEmailReplyTo,
    });
  }

  if (!isDeepEqual(oldEmailSettings, newEmailSettings)) {
    diffs.push({
      type: DOCUMENT_META_DIFF_TYPE.EMAIL_SETTINGS,
      from: JSON.stringify(oldEmailSettings),
      to: JSON.stringify(newEmailSettings),
    });
  }

  return diffs;
};

/**
 * Formats the audit log into a description of the action.
 *
 * Provide a userId to prefix the action with the user, example 'X did Y'.
 */
export const formatDocumentAuditLogAction = (i18n: I18n, auditLog: TDocumentAuditLog, userId?: number) => {
  const isCurrentUser = userId === auditLog.userId;
  const user = auditLog.name || auditLog.email || '';

  const prefix = isCurrentUser ? i18n._(msg`You`) : user || '';

  const description = match(auditLog)
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.CONTENT_CREATED }, () => ({
      anonymous: msg({
        message: `A content was added`,
        context: `Audit log format`,
      }),
      you: msg`You added a content`,
      user: msg`${user} added a content`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.CONTENT_DELETED }, () => ({
      anonymous: msg({
        message: `A content was removed`,
        context: `Audit log format`,
      }),
      you: msg`You removed a content`,
      user: msg`${user} removed a content`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.CONTENT_UPDATED }, () => ({
      anonymous: msg({
        message: `A content was updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated a content`,
      user: msg`${user} updated a content`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_CREATED }, () => ({
      anonymous: msg({
        message: `A field was added`,
        context: `Audit log format`,
      }),
      you: msg`You added a field`,
      user: msg`${user} added a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_DELETED }, () => ({
      anonymous: msg({
        message: `A field was removed`,
        context: `Audit log format`,
      }),
      you: msg`You removed a field`,
      user: msg`${user} removed a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_UPDATED }, () => ({
      anonymous: msg({
        message: `A field was updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated a field`,
      user: msg`${user} updated a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_CREATED }, () => ({
      anonymous: msg({
        message: `A recipient was added`,
        context: `Audit log format`,
      }),
      you: msg`You added a recipient`,
      user: msg`${user} added a recipient`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_DELETED, data: { removedByAdmin: true } }, () => ({
      anonymous: msg({
        message: `A recipient was removed by an administrator`,
        context: `Audit log format`,
      }),
      you: msg`You removed a recipient as an administrator`,
      user: msg`${user} removed a recipient as an administrator`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_DELETED }, () => ({
      anonymous: msg({
        message: `A recipient was removed`,
        context: `Audit log format`,
      }),
      you: msg`You removed a recipient`,
      user: msg`${user} removed a recipient`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_UPDATED }, () => ({
      anonymous: msg({
        message: `A recipient was updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated a recipient`,
      user: msg`${user} updated a recipient`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_AGENT_APPROVAL_REQUESTED }, ({ data }) => ({
      anonymous: msg({
        message: `Agent "${data.agentName}" asked for review before sending`,
        context: `Audit log format`,
      }),
      you: msg`Agent "${data.agentName}" asked you to review and send the document`,
      user: msg`Agent "${data.agentName}" asked ${user} to review and send the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CREATED }, () => ({
      anonymous: msg({
        message: `Document created`,
        context: `Audit log format`,
      }),
      you: msg`You created the document`,
      user: msg`${user} created the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DELETED }, () => ({
      anonymous: msg({
        message: `Document deleted`,
        context: `Audit log format`,
      }),
      you: msg`You deleted the document`,
      user: msg`${user} deleted the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CANCELLED }, () => ({
      anonymous: msg({
        message: `Document cancelled`,
        context: `Audit log format`,
      }),
      you: msg`You cancelled the document`,
      user: msg`${user} cancelled the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELDS_AUTO_INSERTED }, () => ({
      anonymous: msg({
        message: `System auto inserted fields`,
        context: `Audit log format`,
      }),
      you: msg({
        message: `System auto inserted fields`,
        context: `Audit log format`,
      }),
      user: msg({
        message: `System auto inserted fields`,
        context: `Audit log format`,
      }),
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_INSERTED }, () => ({
      anonymous: msg({
        message: `Field signed`,
        context: `Audit log format`,
      }),
      you: msg`You signed a field`,
      user: msg`${user} signed a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_UNINSERTED }, () => ({
      anonymous: msg({
        message: `Field unsigned`,
        context: `Audit log format`,
      }),
      you: msg`You unsigned a field`,
      user: msg`${user} unsigned a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_PREFILLED }, () => ({
      anonymous: msg({
        message: `Field prefilled by assistant`,
        context: `Audit log format`,
      }),
      you: msg`You prefilled a field`,
      user: msg`${user} prefilled a field`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_CONDITION_CLEARED }, () => ({
      anonymous: msg({
        message: `Field cleared because its condition is no longer met`,
        context: `Audit log format`,
      }),
      you: msg`A field you filled was cleared because its condition is no longer met`,
      user: msg`A field filled by ${user} was cleared because its condition is no longer met`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_CALCULATED }, () => ({
      anonymous: msg({
        message: `Calculated field updated`,
        context: `Audit log format`,
      }),
      you: msg`A calculated field was updated after your change`,
      user: msg`A calculated field was updated after a change by ${user}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_VISIBILITY_UPDATED }, () => ({
      anonymous: msg({
        message: `Document visibility updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document visibility`,
      user: msg`${user} updated the document visibility`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_GLOBAL_AUTH_ACCESS_UPDATED }, () => ({
      anonymous: msg({
        message: `Document access auth updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document access auth requirements`,
      user: msg`${user} updated the document access auth requirements`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_GLOBAL_AUTH_ACTION_UPDATED }, () => ({
      anonymous: msg({
        message: `Document signing auth updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document signing auth requirements`,
      user: msg`${user} updated the document signing auth requirements`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_META_UPDATED }, () => ({
      anonymous: msg({
        message: `Document updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document`,
      user: msg`${user} updated the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED }, () => ({
      anonymous: msg({
        message: `Document opened`,
        context: `Audit log format`,
      }),
      you: msg`You opened the document`,
      user: msg`${user} opened the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_VIEWED, data: { linkRequestOnly: true } }, () => ({
      anonymous: msg({
        message: `Signing link requested`,
        context: `Audit log format`,
      }),
      you: msg`You requested the signing link`,
      user: msg`The signing link for ${user} was requested`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_VIEWED }, () => ({
      anonymous: msg({
        message: `Document viewed`,
        context: `Audit log format`,
      }),
      you: msg`You viewed the document`,
      user: msg`${user} viewed the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_TITLE_UPDATED }, () => ({
      anonymous: msg({
        message: `Document title updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document title`,
      user: msg`${user} updated the document title`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_EXTERNAL_ID_UPDATED }, () => ({
      anonymous: msg({
        message: `Document external ID updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated the document external ID`,
      user: msg`${user} updated the document external ID`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SENT }, () => ({
      anonymous: msg({
        message: `Document sent`,
        context: `Audit log format`,
      }),
      you: msg`You sent the document`,
      user: msg`${user} sent the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_MOVED_TO_TEAM }, () => ({
      anonymous: msg({
        message: `Document moved to team`,
        context: `Audit log format`,
      }),
      you: msg`You moved the document to team`,
      user: msg`${user} moved the document to team`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED }, ({ data }) => {
      return match(data.recipientRole)
        .with(RecipientRole.SIGNER, () => ({
          anonymous: msg`Recipient signed the document`,
          you: msg`You signed the document`,
          user: msg`${user} signed the document`,
        }))
        .with(RecipientRole.VIEWER, () => ({
          anonymous: msg`Recipient viewed the document`,
          you: msg`You viewed the document`,
          user: msg`${user} viewed the document`,
        }))
        .with(RecipientRole.APPROVER, () => ({
          anonymous: msg`Recipient approved the document`,
          you: msg`You approved the document`,
          user: msg`${user} approved the document`,
        }))
        .with(RecipientRole.CC, () => ({
          anonymous: msg`Recipient CC'd the document`,
          you: msg`You CC'd the document`,
          user: msg`${user} CC'd the document`,
        }))
        .otherwise(() => ({
          anonymous: msg`Recipient completed their task`,
          you: msg`You completed your task`,
          user: msg`${user} completed their task`,
        }));
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_REJECTED }, ({ data }) => {
      if (data.isExternal) {
        const onBehalfOf = data.onBehalfOfUserName || data.onBehalfOfUserEmail;

        if (onBehalfOf) {
          return {
            anonymous: msg`The document was rejected externally by ${onBehalfOf} on behalf of the recipient`,
            you: msg`The document was rejected externally by ${onBehalfOf} on behalf of the recipient`,
            user: msg`The document was rejected externally by ${onBehalfOf} on behalf of ${user}`,
          };
        }

        return {
          anonymous: msg`Recipient rejected the document externally`,
          you: msg`The document was rejected externally on behalf of the recipient`,
          user: msg`The document was rejected externally on behalf of ${user}`,
        };
      }

      return {
        anonymous: msg`Recipient rejected the document`,
        you: msg`You rejected the document`,
        user: msg`${user} rejected the document`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_REQUESTED }, () => ({
      anonymous: msg`Recipient requested a 2FA token for the document`,
      you: msg`You requested a 2FA token for the document`,
      user: msg`${user} requested a 2FA token for the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_VALIDATED }, () => ({
      anonymous: msg`Recipient validated a 2FA token for the document`,
      you: msg`You validated a 2FA token for the document`,
      user: msg`${user} validated a 2FA token for the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_FAILED }, () => ({
      anonymous: msg`Recipient failed to validate a 2FA token for the document`,
      you: msg`You failed to validate a 2FA token for the document`,
      user: msg`${user} failed to validate a 2FA token for the document`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT }, ({ data }) => {
      if (data.isResending) {
        return {
          anonymous: msg({
            message: `Email resent`,
            context: `Audit log format`,
          }),
          you: msg`You resent an email to ${data.recipientEmail}`,
          user: msg`${user} resent an email to ${data.recipientEmail}`,
        };
      }
      // Solid Ten: the app stopped during the send; the email may or may not have gone out.
      if (data.deliveryUnconfirmed) {
        return {
          anonymous: msg`Email may have been sent (the send was interrupted and not repeated)`,
          you: msg`An email to ${data.recipientEmail} may have been sent (the send was interrupted and not repeated)`,
          user: msg`An email to ${data.recipientEmail} may have been sent (the send was interrupted and not repeated)`,
        };
      }
      // Solid Ten: the signed document went as a download link (too large to attach, or confidential).
      if (data.documentDelivery === 'LINK') {
        return {
          anonymous: msg`Email sent with a download link instead of the attached document`,
          you: msg`You sent an email to ${data.recipientEmail} with a download link instead of the attached document`,
          user: msg`${user} sent an email to ${data.recipientEmail} with a download link instead of the attached document`,
        };
      }

      return {
        anonymous: msg({
          message: `Email sent`,
          context: `Audit log format`,
        }),
        you: msg`You sent an email to ${data.recipientEmail}`,
        user: msg`${user} sent an email to ${data.recipientEmail}`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.SMS_SENT }, ({ data }) => ({
      anonymous: msg({ message: `Text message sent`, context: `Audit log format` }),
      you: msg`You sent a text message to ${data.recipientEmail} at ${data.phoneNumberMasked ?? ''}`,
      user: msg`${user} sent a text message to ${data.recipientEmail} at ${data.phoneNumberMasked ?? ''}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.SMS_FAILED }, ({ data }) => ({
      anonymous: msg({ message: `Text message failed`, context: `Audit log format` }),
      you: msg`A text message to ${data.recipientEmail} failed (${data.reason})`,
      user: msg`A text message to ${data.recipientEmail} failed (${data.reason})`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_COMPLETED }, () => ({
      anonymous: msg({ message: `Document completed`, context: `Audit log format` }),
      you: msg({ message: `Document completed`, context: `Audit log format` }),
      user: msg({ message: `Document completed`, context: `Audit log format` }),
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.ENVELOPE_ITEM_CREATED }, ({ data }) => ({
      anonymous: msg({
        message: `Envelope item created`,
        context: `Audit log format`,
      }),
      you: msg`You created an envelope item with title ${data.envelopeItemTitle}`,
      user: msg`${user} created an envelope item with title ${data.envelopeItemTitle}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.ENVELOPE_ITEM_DELETED }, ({ data }) => ({
      anonymous: msg({
        message: `Envelope item deleted`,
        context: `Audit log format`,
      }),
      you: msg`You deleted an envelope item with title ${data.envelopeItemTitle}`,
      user: msg`${user} deleted an envelope item with title ${data.envelopeItemTitle}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.ENVELOPE_ITEM_UPDATED }, () => ({
      anonymous: msg({
        message: `Envelope item updated`,
        context: `Audit log format`,
      }),
      you: msg`You updated an envelope item`,
      user: msg`${user} updated an envelope item`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.ENVELOPE_ITEM_PDF_REPLACED }, ({ data }) => ({
      anonymous: msg({
        message: `Envelope item PDF replaced`,
        context: `Audit log format`,
      }),
      you: msg`You replaced the PDF for envelope item ${data.envelopeItemTitle}`,
      user: msg`${user} replaced the PDF for envelope item ${data.envelopeItemTitle}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_EXPIRED }, ({ data }) => ({
      anonymous: msg({
        message: `Recipient signing window expired`,
        context: `Audit log format`,
      }),
      you: msg`Signing window expired for ${data.recipientName || data.recipientEmail}`,
      user: msg`Signing window expired for ${data.recipientName || data.recipientEmail}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DELEGATED_OWNER_CREATED }, ({ data }) => {
      const message = msg({
        message: `The document ownership was delegated to ${data.delegatedOwnerName || data.delegatedOwnerEmail} on behalf of ${data.teamName}`,
        context: `Audit log format`,
      });
      return {
        anonymous: message,
        you: message,
        user: message,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_CSC_AUTHENTICATED }, () => ({
      anonymous: msg`Recipient authenticated with the signing provider`,
      you: msg`You authenticated with the signing provider`,
      user: msg`${user} authenticated with the signing provider`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_CSC_AUTHENTICATION_FAILED }, () => ({
      anonymous: msg`Recipient's signing provider authentication failed`,
      you: msg`Your signing provider authentication failed`,
      user: msg`${user}'s signing provider authentication failed`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_CSC_SIGN_REQUESTED }, () => ({
      anonymous: msg`Recipient requested a remote signature`,
      you: msg`You requested a remote signature`,
      user: msg`${user} requested a remote signature`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_CSC_AUTHORIZED }, () => ({
      anonymous: msg`Recipient authorised the remote signature`,
      you: msg`You authorised the remote signature`,
      user: msg`${user} authorised the remote signature`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_CSC_SIGNED }, () => ({
      anonymous: msg`Recipient's remote signature was applied`,
      you: msg`Your remote signature was applied`,
      user: msg`${user}'s remote signature was applied`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SEND_SCHEDULED }, ({ data }) => {
      const time = formatScheduledSendTime(data.scheduledAt, data.timezone);

      return {
        anonymous: msg`Document scheduled to be sent at ${time}`,
        you: msg`You scheduled the document to be sent at ${time}`,
        user: msg`${user} scheduled the document to be sent at ${time}`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SEND_UNSCHEDULED }, () => ({
      anonymous: msg`Scheduled send removed`,
      you: msg`You removed the scheduled send`,
      user: msg`${user} removed the scheduled send`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_LOCKED }, ({ data }) => {
      const message = msg`The access code for ${data.recipientEmail} was locked after ${data.failedAttempts} wrong codes`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_UNLOCKED }, ({ data }) => ({
      anonymous: msg`The wrong access codes for ${data.recipientEmail} were cleared when the document was sent again`,
      you: msg`You cleared the wrong access codes for ${data.recipientEmail} by sending the document again`,
      user: msg`${user} cleared the wrong access codes for ${data.recipientEmail} by sending the document again`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.EMAIL_NOT_DELIVERED }, ({ data }) => {
      const message =
        data.reason === 'LIMIT'
          ? match(data.emailType)
              .with(
                'REMINDER',
                () =>
                  msg`The reminder to ${data.recipientEmail} was not sent: the organization's email limit was reached`,
              )
              .with(
                'DOCUMENT_COMPLETED',
                () =>
                  msg`The signed copy to ${data.recipientEmail} was not sent: the organization's email limit was reached`,
              )
              .with(
                'DOCUMENT_CANCELLED',
                () =>
                  msg`The cancellation email to ${data.recipientEmail} was not sent: the organization's email limit was reached`,
              )
              .with(
                'RECIPIENT_REMOVED',
                () =>
                  msg`The removal email to ${data.recipientEmail} was not sent: the organization's email limit was reached`,
              )
              .otherwise(
                () =>
                  msg`The signing request to ${data.recipientEmail} was not sent: the organization's email limit was reached`,
              )
          : data.emailType === 'DOCUMENT_COMPLETED'
            ? msg`The signed copy to ${data.recipientEmail} could not be delivered after ${data.attempts} attempts`
            : msg`The signing request to ${data.recipientEmail} could not be delivered after ${data.attempts} attempts`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DIRECT_LINK_SUBMISSION_REFUSED }, ({ data }) => {
      const message = msg`A visitor could not submit the direct link form: ${data.problem}`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_DEADLINE_RENEWED }, ({ data }) => {
      const who = data.recipientName || data.recipientEmail;

      return data.wasExpired
        ? {
            anonymous: msg`The expired signing deadline for ${who} was renewed`,
            you: msg`You renewed the expired signing deadline for ${who}`,
            user: msg`${user} renewed the expired signing deadline for ${who}`,
          }
        : {
            anonymous: msg`The signing deadline for ${who} was renewed`,
            you: msg`You renewed the signing deadline for ${who}`,
            user: msg`${user} renewed the signing deadline for ${who}`,
          };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SEAL_FAILED }, ({ data }) => {
      const message = msg`The final PDF could not be made after ${data.attempts} attempts. Solid Ten Sign keeps trying for 6 hours`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SCHEDULED_SEND_FAILED }, ({ data }) => {
      const message = msg`The scheduled send failed: ${data.reason}`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_REASSIGNED }, ({ data }) => {
      const from = data.fromName ? `${data.fromName} (${data.fromEmail})` : data.fromEmail;
      const to = data.toName ? `${data.toName} (${data.toEmail})` : data.toEmail;

      if (data.trigger === 'PHONE_CHANGE') {
        return {
          anonymous: msg`Signing link for ${to} reissued for a new phone number`,
          you: msg`You changed the phone number for ${to}; a new signing link was issued`,
          user: msg`${user} changed the phone number for ${to}; a new signing link was issued`,
        };
      }

      return {
        anonymous: msg`Signing request reassigned from ${from} to ${to}`,
        you: msg`You reassigned the signing request from ${from} to ${to}`,
        user: msg`${user} reassigned the signing request from ${from} to ${to}`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RETENTION_APPLIED }, ({ data }) => {
      const message =
        data.action === 'PURGE'
          ? msg`The document was permanently deleted by the ${data.days}-day retention rule`
          : msg`The document was deleted by the ${data.days}-day retention rule`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_PUBLIC_FORM_SUBMITTED }, ({ data }) => {
      const message = data.emailVerified
        ? msg`${data.submitterEmail} submitted the public form after verifying the email address with a code`
        : msg`${data.submitterEmail} submitted the public form without email verification`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_FILE_UPLOADED }, ({ data }) => ({
      anonymous: msg`File attached: ${data.fileName}`,
      you: msg`You attached the file ${data.fileName}`,
      user: msg`${user} attached the file ${data.fileName}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_FILE_REPLACED }, ({ data }) => ({
      anonymous: msg`Attached file ${data.previousFileName} replaced with ${data.fileName}`,
      you: msg`You replaced the attached file ${data.previousFileName} with ${data.fileName}`,
      user: msg`${user} replaced the attached file ${data.previousFileName} with ${data.fileName}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_FILE_REMOVED }, ({ data }) => {
      if (data.reason === 'SIGNER') {
        return {
          anonymous: msg`Attached file removed: ${data.fileName}`,
          you: msg`You removed the attached file ${data.fileName}`,
          user: msg`${user} removed the attached file ${data.fileName}`,
        };
      }

      const message =
        data.reason === 'CONDITION'
          ? msg`Attached file ${data.fileName} removed because its field's condition is no longer met`
          : msg`Attached file ${data.fileName} removed because the signing request was reassigned`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.IN_PERSON_SESSION_STARTED }, ({ data }) => {
      const host = data.hostName ? `${data.hostName} (${data.hostEmail})` : data.hostEmail;

      return {
        anonymous: msg`In-person signing started, hosted by ${host}`,
        you: msg`You started in-person signing`,
        user: msg`${user} started in-person signing`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.IN_PERSON_SIGNER_STARTED }, ({ data }) => {
      const host = data.hostName ? `${data.hostName} (${data.hostEmail})` : data.hostEmail;
      const signer = data.recipientName ? `${data.recipientName} (${data.recipientEmail})` : data.recipientEmail;

      const message = data.emailCodeVerified
        ? msg`${signer} confirmed their name and email code on a device hosted in person by ${host}`
        : msg`${signer} confirmed their name on a device hosted in person by ${host}`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.IN_PERSON_SESSION_ENDED }, ({ data }) => {
      const host = data.hostName ? `${data.hostName} (${data.hostEmail})` : data.hostEmail;

      const message = match(data.reason)
        .with('PIN_LOCKOUT', () => msg`In-person signing hosted by ${host} ended after too many wrong PIN attempts`)
        .with('EXPIRED', () => msg`In-person signing hosted by ${host} ended because it timed out`)
        .with('ENDED_ELSEWHERE', () => {
          const endedBy = data.endedByName ? `${data.endedByName} (${data.endedByEmail})` : (data.endedByEmail ?? host);

          return msg`In-person signing hosted by ${host} was ended from another browser by ${endedBy}`;
        })
        .otherwise(() => msg`In-person signing hosted by ${host} ended`);

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.COMMENT_CREATED }, ({ data }) => {
      if (data.body !== undefined) {
        const body = data.body;

        return {
          anonymous: msg`A comment was written: "${body}"`,
          you: msg`You wrote a comment: "${body}"`,
          user: msg`${user} wrote a comment: "${body}"`,
        };
      }

      return {
        anonymous: msg`A comment was written`,
        you: msg`You wrote a comment`,
        user: msg`${user} wrote a comment`,
      };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.COMMENT_THREAD_RESOLVED }, ({ data }) =>
      data.resolved
        ? {
            anonymous: msg`A comment thread was marked resolved`,
            you: msg`You marked a comment thread resolved`,
            user: msg`${user} marked a comment thread resolved`,
          }
        : {
            anonymous: msg`A comment thread was opened again`,
            you: msg`You opened a comment thread again`,
            user: msg`${user} opened a comment thread again`,
          },
    )
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.COMMENT_SETTINGS_UPDATED }, ({ data }) => {
      const message = !data.enabled
        ? msg`Comments were turned off for this document`
        : data.sharedThread
          ? msg`Comments were turned on for this document, with one thread for all recipients`
          : msg`Comments were turned on for this document, with one thread for each recipient`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_CODE_SENT }, ({ data }) => {
      const message = msg`A code to open the confidential document was emailed to ${data.recipientEmail}`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_CODE_FAILED }, ({ data }) => {
      const message = msg`A wrong code was entered for ${data.recipientEmail} (${data.failedAttempts} of ${data.maxAttempts})`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED }, ({ data }) => {
      const message =
        data.grantedBy === 'SIGNING'
          ? msg`${data.recipientEmail} can open the signed copy for 30 minutes in the browser they signed in`
          : msg`${data.recipientEmail} entered the right code to open the confidential document`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_OPTION_UPDATED }, ({ data }) =>
      data.isEnabled
        ? {
            anonymous: msg`The document was made confidential: the signed copy is sent as a download link only`,
            you: msg`You made the document confidential: the signed copy is sent as a download link only`,
            user: msg`${user} made the document confidential: the signed copy is sent as a download link only`,
          }
        : {
            anonymous: msg`The document is no longer confidential`,
            you: msg`You made the document no longer confidential`,
            user: msg`${user} made the document no longer confidential`,
          },
    )
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.CONFIDENTIAL_LINK_REQUESTED }, ({ data }) => {
      const message =
        data.notified === 'TEAM_ADMINS'
          ? msg`${data.recipientEmail} asked for a new link to the signed copy; the team admins were asked to approve`
          : msg`${data.recipientEmail} asked for a new link to the signed copy; the sender was asked to approve`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.CONFIDENTIAL_LINK_REQUEST_APPROVED }, ({ data }) => ({
      anonymous: msg`The request for a new link was approved from the email; a new link was sent to ${data.recipientEmail}`,
      you: msg`You approved the request for a new link from the email; a new link was sent to ${data.recipientEmail}`,
      user: msg`${user} approved the request for a new link from the email; a new link was sent to ${data.recipientEmail}`,
    }))
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.ST_UNRECOGNISED_EVENT }, ({ data }) => {
      const message = msg`An event this version cannot show (${data.storedType})`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DOWNLOADED_BY_RECIPIENT }, ({ data }) => {
      const who = data.recipientName || data.recipientEmail;
      const message = data.isDownload
        ? data.version === 'original'
          ? msg`${who} downloaded the original file ${data.envelopeItemTitle}`
          : msg`${who} downloaded the signed file ${data.envelopeItemTitle}`
        : msg`${who} opened ${data.envelopeItemTitle} in the browser`;

      return { anonymous: message, you: message, user: message };
    })
    .with({ type: DOCUMENT_AUDIT_LOG_TYPE.FIELD_FILE_DOWNLOADED }, ({ data }) => ({
      anonymous: msg`Attached file downloaded: ${data.fileName}`,
      you: msg`You downloaded the attached file ${data.fileName}`,
      user: msg`${user} downloaded the attached file ${data.fileName}`,
    }))
    .exhaustive();

  let selectedDescription = description.anonymous;

  if (isCurrentUser) {
    selectedDescription = description.you;
  } else if (user) {
    selectedDescription = description.user;
  }

  return {
    prefix,
    description:
      i18n._(selectedDescription) +
      formatInPersonHostSuffix(i18n, auditLog) +
      formatSignerTimeZoneSuffix(i18n, auditLog),
  };
};
