import { setupI18n } from '@lingui/core';
import { afterEach, describe, expect, it } from 'vitest';

import { getStBuiltInSubjectWithTitle } from './st-email-subject';

// An empty English catalog: the test must not need the compiled catalogs.
const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const base = {
  i18n,
  actionVerb: 'sign',
  documentTitle: 'Master Services Agreement - Newport Consulting',
  isOrganisation: true,
  isSelfSigner: false,
  isDirectTemplate: false,
  isReminder: false,
};

describe('Solid Ten Sign: built-in subject with the document title', () => {
  afterEach(() => {
    delete process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE;
  });

  it('switch off (unset or not exactly "true"): no new subject, the caller keeps its upstream text', () => {
    expect(getStBuiltInSubjectWithTitle(base)).toBeNull();

    process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE = 'TRUE';
    expect(getStBuiltInSubjectWithTitle(base)).toBeNull();
  });

  it('switch on: names the document with the role verb', () => {
    process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE = 'true';

    expect(getStBuiltInSubjectWithTitle(base)).toBe('Please sign: Master Services Agreement - Newport Consulting');
    expect(getStBuiltInSubjectWithTitle({ ...base, actionVerb: 'approve' })).toBe(
      'Please approve: Master Services Agreement - Newport Consulting',
    );
    expect(getStBuiltInSubjectWithTitle({ ...base, isReminder: true })).toBe(
      'Reminder: Please sign: Master Services Agreement - Newport Consulting',
    );
  });

  it('switch on: personal accounts keep the self-signer and direct-template wording, with the title', () => {
    process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE = 'true';

    const personal = { ...base, isOrganisation: false };

    expect(getStBuiltInSubjectWithTitle({ ...personal, isSelfSigner: true })).toBe(
      'Please sign your document: Master Services Agreement - Newport Consulting',
    );
    expect(getStBuiltInSubjectWithTitle({ ...personal, isSelfSigner: true, isDirectTemplate: true })).toBe(
      'Please sign this document created by your direct template: Master Services Agreement - Newport Consulting',
    );
    expect(getStBuiltInSubjectWithTitle({ ...base, isSelfSigner: true })).toBe(
      'Please sign: Master Services Agreement - Newport Consulting',
    );
  });

  it('a title holding braces is kept as text', () => {
    process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE = 'true';

    expect(getStBuiltInSubjectWithTitle({ ...base, documentTitle: 'Deal {signer.email} {0}' })).toBe(
      'Please sign: Deal {signer.email} {0}',
    );
  });
});
