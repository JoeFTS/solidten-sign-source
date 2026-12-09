import { prisma } from '@documenso/prisma';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedBlankTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, type Page, type Route } from '@playwright/test';
import { FieldType } from '@prisma/client';

import { apiSignin } from '../../fixtures/authentication';
import { getEnvelopeEditorSettingsTrigger } from '../../fixtures/envelope-editor';

export const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;

export const CONFIDENTIAL = /Confidential: email a download link only/;
export const BANNER = 'Sync failed, changes not saved';

// First retry leaves ~6 s after the failure, the third ~38 s after it.
export const RETRY_WINDOW_MS = 45_000;

export type TOutage = { down: boolean; requests: number; failed: number };

export type TDraft = {
  envelopeId: string;
  signerEmails: string[];
  teamUrl: string;
};

export const openDraftInEditor = async (page: Page, kind: 'document' | 'template' = 'document'): Promise<TDraft> => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { user, team } = await seedUser({ name: 'Retry Sender', email: `retry-owner-${stamp}@example.com` });
  const signerEmails = [`retry-first-${stamp}@example.com`, `retry-second-${stamp}@example.com`];

  const draft =
    kind === 'template'
      ? await seedBlankTemplate(user, team.id, {
          createTemplateOptions: { title: 'Retry Original', userId: user.id, teamId: team.id, internalVersion: 2 },
        })
      : await seedBlankDocument(user, team.id, {
          internalVersion: 2,
          createDocumentOptions: { title: 'Retry Original' },
        });

  const envelopeItem = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: draft.id } });

  for (const [index, email] of signerEmails.entries()) {
    await prisma.recipient.create({
      data: {
        envelopeId: draft.id,
        email,
        name: `Signer ${index + 1}`,
        token: `retry-${stamp}-${index}`,
        signingOrder: index + 1,
        fields: {
          create: {
            envelopeId: draft.id,
            envelopeItemId: envelopeItem.id,
            type: FieldType.SIGNATURE,
            page: 1,
            positionX: 10,
            positionY: 20 + index * 20,
            width: 20,
            height: 5,
            customText: '',
            inserted: false,
            fieldMeta: { type: 'signature' },
          },
        },
      },
    });
  }

  const section = kind === 'template' ? 'templates' : 'documents';

  await apiSignin({
    page,
    email: user.email,
    redirectPath: `/t/${team.url}/${section}/${draft.id}/edit?step=uploadAndRecipients`,
  });

  await expect(page.getByTestId('envelope-title-input')).toHaveValue('Retry Original');
  await expect(page.locator('#signingOrder')).toBeVisible();

  return { envelopeId: draft.id, signerEmails, teamUrl: team.url };
};

export const simulateOutage = async (page: Page, options: { holdMs?: number } = {}): Promise<TOutage> => {
  const outage: TOutage = { down: true, requests: 0, failed: 0 };

  await page.route('**/api/trpc/**', async (route: Route) => {
    if (!new URL(route.request().url()).pathname.includes('envelope.update')) {
      await route.fallback();

      return;
    }

    outage.requests++;

    if (options.holdMs) {
      await new Promise((resolve) => setTimeout(resolve, options.holdMs));
    }

    if (outage.down) {
      outage.failed++;
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"forced"}' });

      return;
    }

    await route.fallback();
  });

  return outage;
};

// A click first, as a person would: Chrome shows the leave-page prompt only after a user gesture.
export const typeTitle = async (page: Page, title: string) => {
  await page.getByTestId('envelope-title-input').click();
  await page.getByTestId('envelope-title-input').fill(title);
};

export const openSettings = async (page: Page) => {
  await getEnvelopeEditorSettingsTrigger(page).click();
  await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeVisible();
};

export const chooseConfidentialAndRequireAccount = async (page: Page) => {
  await page.getByRole('button', { name: 'Notifications' }).click();
  await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
  await page.getByRole('button', { name: 'Security' }).click();
  await page.getByTestId('documentAccessSelectValue').click();
  await page.locator('[cmdk-item]').filter({ hasText: 'Require account' }).first().click();
  await page.getByTestId('envelope-editor-settings-dialog-header').click();
};

export const closeSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeHidden();
};

export const readStored = async (envelopeId: string) => {
  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { documentMeta: true, recipients: { orderBy: { signingOrder: 'asc' } } },
  });

  const emailSettings = (envelope.documentMeta.emailSettings ?? {}) as Record<string, unknown>;
  const authOptions = (envelope.authOptions ?? {}) as { globalAccessAuth?: string[] };

  return {
    title: envelope.title,
    status: envelope.status,
    signingOrder: envelope.documentMeta.signingOrder,
    linkOnly: emailSettings.completedCopyLinkOnly ?? false,
    accessAuth: authOptions.globalAccessAuth ?? [],
    recipientNames: envelope.recipients.map((recipient) => recipient.name),
  };
};

export const searchMails = async (email: string) => {
  const response = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  const body = (await response.json()) as { messages_count?: number; messages?: { Subject: string }[] };

  return { count: body.messages_count ?? 0, subjects: (body.messages ?? []).map((message) => message.Subject) };
};

export const banner = (page: Page) => page.getByText(BANNER);
