import type { DocumentMeta } from '@prisma/client';
import { DocumentDistributionMethod } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { DEFAULT_DOCUMENT_EMAIL_SETTINGS, ZDocumentEmailSettingsRequestSchema } from '../../types/document-email';
import { extractDerivedDocumentMeta } from '../../utils/document';
import { generateDefaultOrganisationSettings } from '../../utils/organisations';
import { withLinkOnlyFrom } from '../../utils/st-link-only';
import { extractDerivedTeamSettings, generateDefaultTeamSettings } from '../../utils/teams';
import { isCompletedCopyLinkOnly, planCompletedCopyDelivery } from './completed-copy-link-only';

const MB = 1024 * 1024;
const LIMIT = 7 * MB;

const meta = (emailSettings: unknown) =>
  ({ emailSettings, distributionMethod: DocumentDistributionMethod.EMAIL }) as unknown as DocumentMeta;

const settingsFor = ({ org, team }: { org?: boolean; team?: boolean | null }) =>
  extractDerivedTeamSettings(
    {
      ...generateDefaultOrganisationSettings(),
      emailDocumentSettings: { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: org ?? false },
    },
    {
      ...generateDefaultTeamSettings(),
      emailDocumentSettings:
        team === null || team === undefined
          ? null
          : { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: team },
    },
  );

const derivedLinkOnly = (settings: ReturnType<typeof settingsFor>, emailSettings?: unknown) =>
  isCompletedCopyLinkOnly(
    meta(extractDerivedDocumentMeta(settings, emailSettings ? meta(emailSettings) : undefined).emailSettings),
  );

describe('Solid Ten Sign: confidential documents are emailed as a link only', () => {
  it('sends the link whatever the size when on; by size when off', () => {
    expect(planCompletedCopyDelivery({ isLinkOnly: true, totalBytes: 1, limitBytes: LIMIT })).toBe('LINK');
    expect(planCompletedCopyDelivery({ isLinkOnly: true, totalBytes: 30 * MB, limitBytes: LIMIT })).toBe('LINK');
    expect(planCompletedCopyDelivery({ isLinkOnly: false, totalBytes: LIMIT, limitBytes: LIMIT })).toBe('ATTACHMENT');
    expect(planCompletedCopyDelivery({ isLinkOnly: false, totalBytes: LIMIT + 1, limitBytes: LIMIT })).toBe('LINK');
    expect(planCompletedCopyDelivery({ isLinkOnly: false, totalBytes: null, limitBytes: LIMIT })).toBe('LINK');
  });

  it('reads the document option; a document without it (made before the option) attaches as before', () => {
    expect(isCompletedCopyLinkOnly(meta({ completedCopyLinkOnly: true }))).toBe(true);
    expect(isCompletedCopyLinkOnly(meta({ completedCopyLinkOnly: false }))).toBe(false);
    expect(isCompletedCopyLinkOnly(meta({ documentCompleted: true }))).toBe(false);
    expect(isCompletedCopyLinkOnly(meta(null))).toBe(false);
    expect(isCompletedCopyLinkOnly(null)).toBe(false);
    expect(isCompletedCopyLinkOnly(meta({ completedCopyLinkOnly: 'yes' }))).toBe(false);
  });

  it('a bad value in another stored email setting does not reset the choice', () => {
    expect(isCompletedCopyLinkOnly(meta({ completedCopyLinkOnly: true, documentPending: 'no' }))).toBe(true);
  });

  it('a new document takes the organisation default, or the team default when the team overrides it', () => {
    expect(derivedLinkOnly(settingsFor({ org: true }))).toBe(true);
    expect(derivedLinkOnly(settingsFor({ org: false }))).toBe(false);
    expect(derivedLinkOnly(settingsFor({ org: true, team: false }))).toBe(false);
    expect(derivedLinkOnly(settingsFor({ org: false, team: true }))).toBe(true);

    const teamOverrideWithoutChoice = extractDerivedTeamSettings(
      {
        ...generateDefaultOrganisationSettings(),
        emailDocumentSettings: { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: true },
      },
      { ...generateDefaultTeamSettings(), emailDocumentSettings: { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS } },
    );
    expect(derivedLinkOnly(teamOverrideWithoutChoice)).toBe(true);
  });

  it('the document option overrides the default; email settings without it take the default', () => {
    const confidentialTeam = settingsFor({ team: true });
    const openTeam = settingsFor({ team: false });

    expect(
      derivedLinkOnly(confidentialTeam, { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: false }),
    ).toBe(false);
    expect(derivedLinkOnly(openTeam, { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: true })).toBe(true);

    const withoutOption = DEFAULT_DOCUMENT_EMAIL_SETTINGS;

    expect(derivedLinkOnly(confidentialTeam, withoutOption)).toBe(true);
    expect(derivedLinkOnly(openTeam, withoutOption)).toBe(false);
  });

  it('an update that leaves the option out keeps the stored value; an explicit value replaces it', () => {
    const withoutOption = DEFAULT_DOCUMENT_EMAIL_SETTINGS;
    const stored = { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: true };

    expect(withLinkOnlyFrom(withoutOption, stored)?.completedCopyLinkOnly).toBe(true);
    expect(withLinkOnlyFrom({ ...withoutOption, completedCopyLinkOnly: false }, stored)?.completedCopyLinkOnly).toBe(
      false,
    );
    expect(withLinkOnlyFrom(withoutOption, null)?.completedCopyLinkOnly).toBeUndefined();
    expect(withLinkOnlyFrom(undefined, stored)).toBeUndefined();
  });

  it('an API request with a bad value is refused, not reset to the defaults', () => {
    expect(ZDocumentEmailSettingsRequestSchema.safeParse({ completedCopyLinkOnly: 'yes' }).success).toBe(false);
    expect(
      ZDocumentEmailSettingsRequestSchema.safeParse({ completedCopyLinkOnly: true, documentPending: 'no' }).success,
    ).toBe(false);
    expect(ZDocumentEmailSettingsRequestSchema.parse({ completedCopyLinkOnly: true }).completedCopyLinkOnly).toBe(true);
    expect(ZDocumentEmailSettingsRequestSchema.parse({ documentCompleted: false })).toEqual({
      ...DEFAULT_DOCUMENT_EMAIL_SETTINGS,
      documentCompleted: false,
    });
  });
});
