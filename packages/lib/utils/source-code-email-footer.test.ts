import { renderWithI18N } from '@documenso/email/render';
import { DocumentCompletedEmailTemplate } from '@documenso/email/templates/document-completed';
import { DocumentInviteEmailTemplate } from '@documenso/email/templates/document-invite';
import { EmailLinkSigninTemplate } from '@documenso/email/templates/email-link-signin';
import { setupI18n } from '@lingui/core';
import { RecipientRole } from '@prisma/client';
import React, { createElement } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_SOURCE_CODE_URL, NEXT_PUBLIC_ST_SOURCE_URL } from '../constants/source-code';

// The email templates use the classic JSX transform here; lib's vitest has no React plugin.
(globalThis as { React?: typeof React }).React = React;

// An empty English catalog, as in sms/message.test.ts: the test must not need the compiled
// catalogs (translations/*/web.mjs are build output, not in git). Messages fall back to their source text.
const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

// A configured URL as well as the default: an email must carry neither.
const CONFIGURED_SOURCE_URL = 'https://code.example.org/st-source-probe';

const HIDE_POWERED_BY = {
  brandingEnabled: true,
  brandingUrl: '',
  brandingLogo: '',
  brandingCompanyDetails: '',
  brandingHidePoweredBy: true,
};

const EMAILS = [
  {
    name: 'signing request',
    hasSentUsing: true,
    template: createElement(DocumentInviteEmailTemplate, {
      documentName: 'Source link test',
      inviterName: 'Staff',
      inviterEmail: 'staff@example.com',
      assetBaseUrl: 'http://localhost:3000',
      signDocumentLink: 'http://localhost:3000/sign/token',
      role: RecipientRole.SIGNER,
    }),
  },
  {
    name: 'completed',
    hasSentUsing: true,
    template: createElement(DocumentCompletedEmailTemplate, {
      documentName: 'Source link test',
      assetBaseUrl: 'http://localhost:3000',
      downloadLink: 'http://localhost:3000/d',
    }),
  },
  {
    // The sign-in email is not a document email: it never has the "sent using" sentence.
    name: 'sign-in link',
    hasSentUsing: false,
    template: createElement(EmailLinkSigninTemplate, {
      signInLink: 'http://localhost:3000/signin/link',
      assetBaseUrl: 'http://localhost:3000',
    }),
  },
];

/** Solid Ten Sign (Joe, 2026-12-05): the source code link shows only in the Help FAQ, never in an email. */
describe('emails carry no source code link', () => {
  const previous = process.env.NEXT_PUBLIC_ST_SOURCE_URL;

  beforeAll(() => {
    process.env.NEXT_PUBLIC_ST_SOURCE_URL = CONFIGURED_SOURCE_URL;
  });

  afterAll(() => {
    process.env.NEXT_PUBLIC_ST_SOURCE_URL = previous;
  });

  const expectNoSourceLink = (html: string) => {
    expect(NEXT_PUBLIC_ST_SOURCE_URL()).toBe(CONFIGURED_SOURCE_URL);
    expect(html).not.toContain(CONFIGURED_SOURCE_URL);
    expect(html).not.toContain(DEFAULT_SOURCE_CODE_URL);
    expect(html).not.toContain('solidten-sign-source');
    expect(html).not.toMatch(/source code/i);
  };

  for (const email of EMAILS) {
    it(`${email.name}, with the default footer`, async () => {
      const html = await renderWithI18N(email.template, { i18n });

      expect(html.includes('This document was sent using')).toBe(email.hasSentUsing);
      expectNoSourceLink(html);
    });

    it(`${email.name}, with "sent using" hidden by branding`, async () => {
      const html = await renderWithI18N(email.template, { i18n, branding: HIDE_POWERED_BY });

      expect(html).not.toContain('This document was sent using');
      expectNoSourceLink(html);
    });
  }
});
