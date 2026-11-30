import { FieldType } from '@prisma/client';

import { ZFieldMetaSchema } from '../types/field-meta';
import { extractInitials } from '../utils/recipient-formatter';

/**
 * Solid Ten Sign (audit 2, A2-27 review): the server's own value for a read-only EMAIL, NAME or
 * INITIALS field (these types have no preset).
 *
 * The signing pages do not send the sender's value for these fields. The version-1 page and its
 * embed send the signed-in user's account name, or the "Full Name" the signer edited, for NAME and
 * INITIALS (document-signing-auto-sign.tsx). So the route does not compare the submitted value
 * with the stored one: it stores the server's value in its place. A read-only field then never
 * takes a value the sender did not allow, and a normal signer is never refused.
 *
 * Returns `undefined` when the field is not such a field, or when the person has no stored value
 * of that kind (a recipient without a name gives their own, as the signing page asks; only the
 * type rules then apply).
 */
export const getReadOnlyIdentityValue = (
  field: { type: FieldType; fieldMeta: unknown },
  person: { name?: string | null; email?: string | null } | null | undefined,
): string | undefined => {
  if (field.type !== FieldType.NAME && field.type !== FieldType.INITIALS && field.type !== FieldType.EMAIL) {
    return undefined;
  }

  const meta = ZFieldMetaSchema.safeParse(field.fieldMeta);

  if (!meta.success || !meta.data || !('readOnly' in meta.data) || meta.data.readOnly !== true) {
    return undefined;
  }

  const name = person?.name?.trim() ? person.name : undefined;
  const email = person?.email?.trim() ? person.email.trim().toLowerCase() : undefined;

  switch (field.type) {
    case FieldType.NAME:
      return name;
    case FieldType.INITIALS:
      return name === undefined ? undefined : extractInitials(name) || undefined;
    case FieldType.EMAIL:
      return email;
  }

  return undefined;
};
