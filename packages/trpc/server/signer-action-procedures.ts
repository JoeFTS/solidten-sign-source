/**
 * Solid Ten Sign (NEXT_PRIVATE_ST_OPENED_BY_SIGNER): the procedures a signer uses to change the
 * envelope with a link token. Before each runs, "opened" is recorded with that request's metadata
 * (ensureOpenedBeforeSignerAction), so the audit log never shows "signed" before "opened".
 *
 * Left out on purpose:
 * - envelope.recipient.report: reporting an abusive sender from the email link does not mean the
 *   document was opened.
 * - queries (the link status poll, field and comment lists): reading changes nothing.
 *
 * A new token-authorized signer mutation belongs here.
 */
export const SIGNER_ACTION_PROCEDURES = new Set([
  'field.signFieldWithToken',
  'field.removeSignedFieldWithToken',
  'envelope.field.sign',
  'recipient.completeDocumentWithToken',
  'recipient.rejectDocumentWithToken',
  'fieldFile.upload',
  'fieldFile.remove',
  'lifecycle.reassignRecipientWithToken',
  'comment.postAsRecipient',
  'document.accessAuth.request2FAEmail',
  'embeddingPresign.persistEmbedSignature',
  'enterprise.csc.signEnvelope',
]);
