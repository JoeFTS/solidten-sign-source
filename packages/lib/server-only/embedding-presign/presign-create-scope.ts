/**
 * Solid Ten Sign (A2-29): a presign token scoped to one envelope may edit that
 * envelope only. It must not create new documents, envelopes or templates, or
 * upload the PDF for one: those paths need an unscoped presign token.
 */
export const PRESIGN_SCOPED_CREATE_MESSAGE =
  'This presign token is limited to one envelope and cannot create new ones.';

/** Whether the token's scope claim allows creating (only a token without a scope does). */
export const isPresignScopeAllowedToCreate = (scope: unknown) => scope === undefined || scope === null || scope === '';
