import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';

import { isStSubjectWithTitleEnabled } from '../constants/st-email-defaults';

type GetStBuiltInSubjectOptions = {
  i18n: I18n;
  /** The role verb, already translated and lower case ("sign", "approve", "view"). */
  actionVerb: string;
  documentTitle: string;
  isOrganisation: boolean;
  isSelfSigner: boolean;
  isDirectTemplate: boolean;
  isReminder: boolean;
};

/**
 * The built-in subject with the document title (NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE), or null
 * when the switch is off and the caller keeps its upstream text. The precedence matches the signing
 * email: an organisation always gets the plain form; otherwise direct template, then self-signer.
 */
export const getStBuiltInSubjectWithTitle = ({
  i18n,
  actionVerb,
  documentTitle,
  isOrganisation,
  isSelfSigner,
  isDirectTemplate,
  isReminder,
}: GetStBuiltInSubjectOptions): string | null => {
  if (!isStSubjectWithTitleEnabled()) {
    return null;
  }

  let subject = i18n._(msg`Please ${actionVerb}: ${documentTitle}`);

  if (!isOrganisation && isDirectTemplate) {
    subject = i18n._(msg`Please ${actionVerb} this document created by your direct template: ${documentTitle}`);
  } else if (!isOrganisation && isSelfSigner) {
    subject = i18n._(msg`Please ${actionVerb} your document: ${documentTitle}`);
  }

  return isReminder ? i18n._(msg`Reminder: ${subject}`) : subject;
};
