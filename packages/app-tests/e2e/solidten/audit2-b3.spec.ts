import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createEmbeddingPresignToken } from '@documenso/lib/server-only/embedding-presign/create-embedding-presign-token';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { mapSecondaryIdToTemplateId } from '@documenso/lib/utils/envelope';
import { prisma } from '@documenso/prisma';
import { DocumentDataType } from '@documenso/prisma/client';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedBlankTemplate, seedDirectTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';

/**
 * Solid Ten Sign: regression tests for audit 2, builder b3 (stored PDFs and deletes). Each test
 * names its finding.
 */

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const apiUrl = `${WEBAPP_BASE_URL}/api/v2-beta`;

const examplePdf = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

test.describe.configure({ mode: 'parallel' });

const createOwner = async () => {
  const { user, team } = await seedUser();
  const { token } = await createApiToken({ userId: user.id, teamId: team.id, tokenName: 'audit2-b3', expiresIn: null });

  return { user, team, token, authHeaders: { Authorization: `Bearer ${token}` } };
};

/** A stored PDF with no envelope: what a hard delete used to leave behind. */
const createOrphanDocumentData = async () =>
  await prisma.documentData.create({
    data: { type: DocumentDataType.BYTES_64, data: examplePdf.toString('base64'), initialData: '' },
  });

const uploadPdf = async (request: APIRequestContext, presignToken: string) => {
  const formData = new FormData();
  formData.append('file', new File([examplePdf], 'audit2-b3.pdf', { type: 'application/pdf' }));

  const res = await request.post(`${WEBAPP_BASE_URL}/api/files/upload-pdf`, {
    headers: { Authorization: `Bearer ${presignToken}` },
    multipart: formData,
  });

  expect(res.status()).toBe(200);

  return ((await res.json()) as { id: string }).id;
};

test('A2-7: embedding create refuses a stored PDF the caller did not upload, and accepts its own upload', async ({
  request,
}) => {
  const attacker = await createOwner();
  const { token: presignToken } = await createEmbeddingPresignToken({ apiToken: attacker.token });
  const orphan = await createOrphanDocumentData();

  const refused = await request.post(`${WEBAPP_BASE_URL}/api/trpc/embeddingPresign.createEmbeddingDocument`, {
    headers: { Authorization: `Bearer ${presignToken}`, 'Content-Type': 'application/json' },
    data: { json: { title: '[TEST] A2-7 foreign', documentDataId: orphan.id, recipients: [] } },
  });

  expect(refused.ok()).toBeFalsy();
  expect(await prisma.envelopeItem.count({ where: { documentDataId: orphan.id } })).toBe(0);

  const ownId = await uploadPdf(request, presignToken);

  const accepted = await request.post(`${WEBAPP_BASE_URL}/api/trpc/embeddingPresign.createEmbeddingDocument`, {
    headers: { Authorization: `Bearer ${presignToken}`, 'Content-Type': 'application/json' },
    data: { json: { title: '[TEST] A2-7 own', documentDataId: ownId, recipients: [] } },
  });

  expect(accepted.status()).toBe(200);
  expect(await prisma.envelopeItem.count({ where: { documentDataId: ownId } })).toBe(1);
});

test('A2-5: template use refuses a custom stored PDF of another team', async ({ request }) => {
  const victim = await createOwner();
  const victimDocument = await seedBlankDocument(victim.user, victim.team.id, { internalVersion: 2 });
  const [victimItem] = await prisma.envelopeItem.findMany({ where: { envelopeId: victimDocument.id } });

  const attacker = await createOwner();
  const template = await seedBlankTemplate(attacker.user, attacker.team.id);

  for (const documentDataId of [victimItem.documentDataId, (await createOrphanDocumentData()).id]) {
    const res = await request.post(`${apiUrl}/template/use`, {
      headers: { ...attacker.authHeaders, 'Content-Type': 'application/json' },
      data: {
        templateId: mapSecondaryIdToTemplateId(template.secondaryId),
        recipients: [],
        customDocumentDataId: documentDataId,
      },
    });

    expect(res.status()).toBe(404);
  }

  expect(await prisma.envelope.count({ where: { teamId: attacker.team.id, type: 'DOCUMENT' } })).toBe(0);
});

test('A2-25 / A2-24: deleting a draft erases its stored PDF, meta and audit rows', async ({ request }) => {
  const owner = await createOwner();
  const document = await seedBlankDocument(owner.user, owner.team.id, { internalVersion: 2 });
  const items = await prisma.envelopeItem.findMany({ where: { envelopeId: document.id } });
  const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id: document.id } });

  const marker = await prisma.documentAuditLog.create({
    data: {
      envelopeId: document.id,
      type: 'DOCUMENT_OPENED',
      data: {},
      email: 'signer-a2-24@audit2.test',
      name: 'Signer',
      ipAddress: '203.0.113.9',
      userAgent: 'audit2-b3',
    },
  });

  const res = await request.post(`${apiUrl}/envelope/delete`, {
    headers: { ...owner.authHeaders, 'Content-Type': 'application/json' },
    data: { envelopeId: document.id },
  });

  expect(res.status()).toBe(200);
  expect(await prisma.envelope.count({ where: { id: document.id } })).toBe(0);

  // A2-25: no stored PDF and no meta row stays.
  expect(await prisma.documentData.count({ where: { id: { in: items.map((item) => item.documentDataId) } } })).toBe(0);
  expect(await prisma.documentMeta.count({ where: { id: envelope.documentMetaId } })).toBe(0);

  // A2-24: the audit rows are gone; the one record kept carries no personal data.
  expect(await prisma.documentAuditLog.count({ where: { id: marker.id } })).toBe(0);
  expect(
    await prisma.documentAuditLog.count({
      where: { envelopeId: null, userId: owner.user.id, OR: [{ email: { not: null } }, { ipAddress: { not: null } }] },
    }),
  ).toBe(0);
});

test('A2-44: the placeholder token stops reading the template PDF once the direct link is off', async ({ request }) => {
  const owner = await createOwner();
  const template = await seedDirectTemplate({ userId: owner.user.id, teamId: owner.team.id });

  const full = await prisma.envelope.findUniqueOrThrow({
    where: { id: template.id },
    include: { directLink: true, recipients: true, envelopeItems: true },
  });
  const placeholder = full.recipients.find((recipient) => recipient.id === full.directLink?.directTemplateRecipientId);

  expect(placeholder).toBeDefined();

  const url = `${WEBAPP_BASE_URL}/api/files/token/${placeholder!.token}/envelopeItem/${full.envelopeItems[0].id}`;

  expect((await request.get(url)).status()).toBe(200);

  await prisma.templateDirectLink.update({ where: { envelopeId: template.id }, data: { enabled: false } });

  expect((await request.get(url)).ok()).toBeFalsy();
});
