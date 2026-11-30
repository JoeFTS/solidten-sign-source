import type { JobRunIO } from '@documenso/lib/jobs/client/_internal/job';
import { run as runExecuteWebhook } from '@documenso/lib/jobs/definitions/internal/execute-webhook.handler';
import { run as runRetrySweep } from '@documenso/lib/jobs/definitions/internal/retry-webhook-calls-sweep.handler';
import { createEnvelopeFields } from '@documenso/lib/server-only/field/create-envelope-fields';
import {
  FIELD_LIMIT_MESSAGE,
  FIELD_REMOVAL_LIMIT_MESSAGE,
  MAX_FIELDS_PER_ENVELOPE,
} from '@documenso/lib/server-only/field/field-count-limit';
import { setFieldsForTemplate } from '@documenso/lib/server-only/field/set-fields-for-template';
import { editWebhook } from '@documenso/lib/server-only/webhooks/edit-webhook';
import { triggerTestWebhook } from '@documenso/lib/server-only/webhooks/trigger-test-webhook';
import { isWebhookCreatorStillAllowed } from '@documenso/lib/server-only/webhooks/webhook-creator-access';
import { WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE } from '@documenso/lib/server-only/webhooks/webhook-creator-paused';
import { prisma } from '@documenso/prisma';
import { FieldType, Prisma, TeamMemberRole, WebhookCallStatus, WebhookTriggerEvents } from '@documenso/prisma/client';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedDirectTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import pg from 'pg';

/**
 * Solid Ten Sign: regression tests for the fix-up round f6 (review r5 of b6 and b7, 11/24).
 * Database only: each test calls the server code or the job handler directly.
 */

test.describe.configure({ mode: 'serial' });

const fakeIo = () =>
  ({
    runTask: async <T>(_name: string, task: () => Promise<T>) => await task(),
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, log: () => {} },
  }) as unknown as JobRunIO;

/** A webhook made by a person who is now only a MEMBER of the team (lost the manage role). */
const seedPausedWebhook = async () => {
  const { user: owner, team } = await seedUser();
  const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });

  const webhook = await prisma.webhook.create({
    data: {
      // Port 9 (discard) on loopback: nothing must ever be sent there in these tests.
      webhookUrl: 'https://127.0.0.1:9/f6-never-called',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_SENT],
      enabled: true,
      userId: member.id,
      teamId: team.id,
    },
  });

  return { owner, member, team, webhook };
};

test('[A2-14 review] a skipped retry of a paused webhook ends and is logged with the reason', async () => {
  const { webhook } = await seedPausedWebhook();

  const failedCall = await prisma.webhookCall.create({
    data: {
      url: webhook.webhookUrl,
      event: WebhookTriggerEvents.DOCUMENT_SENT,
      status: WebhookCallStatus.FAILED,
      requestBody: { event: 'DOCUMENT_SENT', payload: { id: 1 } },
      responseCode: 500,
      webhookId: webhook.id,
      attempt: 1,
      // The sweep's lease: the call was claimed and a retry job queued.
      nextAttemptAt: new Date(Date.now() + 10 * 60_000),
    },
  });

  await runExecuteWebhook({
    payload: {
      event: WebhookTriggerEvents.DOCUMENT_SENT,
      webhookId: webhook.id,
      data: { id: 1 },
      attempt: 2,
      retryOfCallId: failedCall.id,
    },
    io: fakeIo(),
  });

  // Before the fix the lease stayed, so the sweep claimed the call again every 10 minutes.
  const original = await prisma.webhookCall.findUniqueOrThrow({ where: { id: failedCall.id } });
  expect(original.nextAttemptAt).toBeNull();

  const calls = await prisma.webhookCall.findMany({ where: { webhookId: webhook.id, attempt: 2 } });
  expect(calls).toHaveLength(1);
  expect(calls[0].status).toBe(WebhookCallStatus.FAILED);
  expect(calls[0].nextAttemptAt).toBeNull();
  expect(calls[0].responseBody).toEqual({ skipped: true, reason: WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE });
});

test('[A2-14 review] "test" on a paused webhook gives the reason; an admin who saves it takes it over', async () => {
  const { owner, team, webhook } = await seedPausedWebhook();

  await expect(
    triggerTestWebhook({
      id: webhook.id,
      event: WebhookTriggerEvents.DOCUMENT_SENT,
      userId: owner.id,
      teamId: team.id,
    }),
  ).rejects.toThrow(WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE);

  expect(await isWebhookCreatorStillAllowed(webhook)).toBe(false);

  await editWebhook({ id: webhook.id, data: { enabled: true }, userId: owner.id, teamId: team.id });

  const saved = await prisma.webhook.findUniqueOrThrow({ where: { id: webhook.id } });
  expect(saved.userId).toBe(owner.id);
  expect(await isWebhookCreatorStillAllowed(saved)).toBe(true);
});

/* -------------------------------------------------------------------------- */
/*            A2-30 review: one direct-link lock per template (SQL)           */
/* -------------------------------------------------------------------------- */

/** A V2 template, link on, whose direct signer has two unconditional signature fields. */
const seedLinkedTemplate = async () => {
  const { user, team } = await seedUser();
  const template = await seedDirectTemplate({
    title: `f6 ${Date.now()}`,
    userId: user.id,
    teamId: team.id,
    internalVersion: 2,
  });

  if (!template.directLink) {
    throw new Error('no direct link');
  }

  const recipientId = template.directLink.directTemplateRecipientId;
  const first = await prisma.field.findFirstOrThrow({ where: { envelopeId: template.id, type: FieldType.SIGNATURE } });
  const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: template.id } });
  const second = await prisma.field.create({
    data: {
      envelopeId: template.id,
      envelopeItemId: item.id,
      recipientId,
      type: FieldType.SIGNATURE,
      page: 1,
      positionX: new Prisma.Decimal(10),
      positionY: new Prisma.Decimal(60),
      width: new Prisma.Decimal(20),
      height: new Prisma.Decimal(5),
      customText: '',
      inserted: false,
    },
  });

  return { template, link: template.directLink, recipientId, first, second };
};

const withClients = async (run: (a: pg.Client, b: pg.Client) => Promise<void>) => {
  const url = process.env.NEXT_PRIVATE_DATABASE_URL;

  if (!url) {
    throw new Error('needs NEXT_PRIVATE_DATABASE_URL');
  }

  const a = new pg.Client({ connectionString: url, statement_timeout: 15_000 });
  const b = new pg.Client({ connectionString: url, statement_timeout: 15_000 });
  await a.connect();
  await b.connect();

  try {
    await run(a, b);
  } finally {
    await a.query('ROLLBACK').catch(() => {});
    await b.query('ROLLBACK').catch(() => {});
    await a.end();
    await b.end();
  }
};

/** Runs the statements in one transaction and returns the error text of the COMMIT ('' when it passed). */
const commitError = async (client: pg.Client, statements: Array<[string, unknown[]]>) => {
  await client.query('BEGIN');

  for (const [sql, values] of statements) {
    await client.query(sql, values);
  }

  return await client.query('COMMIT').then(
    () => '',
    (error: unknown) => String(error),
  );
};

test('[A2-30 review] every direct-link refusal still fires with the per-template lock', async () => {
  await withClients(async (a) => {
    // Field check: the direct signer's last unconditional signature field.
    const t1 = await seedLinkedTemplate();
    expect(
      await commitError(a, [['DELETE FROM "Field" WHERE "id" IN ($1, $2)', [t1.first.id, t1.second.id]]]),
    ).toContain('ST_DIRECT_LINK_FIXED_SIGNATURE:direct');

    // Recipient check: the direct signer stops being a SIGNER while the link is on.
    const t2 = await seedLinkedTemplate();
    expect(
      await commitError(a, [[`UPDATE "Recipient" SET "role" = 'VIEWER' WHERE "id" = $1`, [t2.recipientId]]]),
    ).toContain('ST_DIRECT_LINK_SIGNER:role');

    // Recipient check: the direct signer is removed while the link is on.
    const t2b = await seedLinkedTemplate();
    expect(await commitError(a, [['DELETE FROM "Recipient" WHERE "id" = $1', [t2b.recipientId]]])).toContain(
      'ST_DIRECT_LINK_SIGNER:removed',
    );

    // Enable check: the signer is not a SIGNER.
    const t3 = await seedLinkedTemplate();
    await prisma.templateDirectLink.update({ where: { id: t3.link.id }, data: { enabled: false } });
    await prisma.recipient.update({ where: { id: t3.recipientId }, data: { role: 'VIEWER' } });
    expect(
      await commitError(a, [['UPDATE "TemplateDirectLink" SET "enabled" = true WHERE "id" = $1', [t3.link.id]]]),
    ).toContain('ST_DIRECT_LINK_ENABLE:role');

    // Enable check: the signer has no unconditional signature field.
    const t4 = await seedLinkedTemplate();
    await prisma.templateDirectLink.update({ where: { id: t4.link.id }, data: { enabled: false } });
    await prisma.field.deleteMany({ where: { id: { in: [t4.first.id, t4.second.id] } } });
    expect(
      await commitError(a, [['UPDATE "TemplateDirectLink" SET "enabled" = true WHERE "id" = $1', [t4.link.id]]]),
    ).toContain('ST_DIRECT_LINK_ENABLE:signature');

    // Enable check: the signer is not on this template.
    const t5 = await seedLinkedTemplate();
    const other = await seedLinkedTemplate();
    expect(
      await commitError(a, [
        [
          'UPDATE "TemplateDirectLink" SET "directTemplateRecipientId" = $1 WHERE "id" = $2',
          [other.recipientId, t5.link.id],
        ],
      ]),
    ).toContain('ST_DIRECT_LINK_ENABLE:missing');

    // Allowed changes still pass: one of two signature fields, and turning a link off.
    const t6 = await seedLinkedTemplate();
    expect(await commitError(a, [['DELETE FROM "Field" WHERE "id" = $1', [t6.first.id]]])).toBe('');
    expect(
      await commitError(a, [['UPDATE "TemplateDirectLink" SET "enabled" = false WHERE "id" = $1', [t6.link.id]]]),
    ).toBe('');
  });
});

test('[A2-30 review] a check on one template no longer waits for another template; the same template still waits', async () => {
  const templateA = await seedLinkedTemplate();
  const templateB = await seedLinkedTemplate();

  await withClients(async (a, b) => {
    // a runs its check now (it takes the lock) and keeps the transaction open.
    await a.query('BEGIN');
    await a.query('DELETE FROM "Field" WHERE "id" = $1', [templateA.first.id]);
    await a.query('SET CONSTRAINTS ALL IMMEDIATE');

    await b.query(`SET lock_timeout = '2s'`);

    // Another template: no wait. With the old shared key this COMMIT hit the lock timeout.
    const startedAt = Date.now();
    expect(await commitError(b, [['DELETE FROM "Field" WHERE "id" = $1', [templateB.first.id]]])).toBe('');
    expect(Date.now() - startedAt).toBeLessThan(1500);

    // The same template: still waits for a (this is what closes the write-skew race).
    expect(await commitError(b, [['DELETE FROM "Field" WHERE "id" = $1', [templateA.second.id]]])).toContain(
      'lock timeout',
    );

    await a.query('COMMIT');
  });
});

test('[A2-30 review] two transactions that lock two templates in opposite order do not deadlock', async () => {
  const templateA = await seedLinkedTemplate();
  const templateB = await seedLinkedTemplate();

  await withClients(async (a, b) => {
    await a.query('BEGIN');
    await a.query('DELETE FROM "Field" WHERE "id" = $1', [templateA.first.id]);
    await a.query('SET CONSTRAINTS ALL IMMEDIATE');

    await b.query('BEGIN');
    await b.query('DELETE FROM "Field" WHERE "id" = $1', [templateB.first.id]);
    await b.query('SET CONSTRAINTS ALL IMMEDIATE');

    const step = async (client: pg.Client, fieldId: number) => {
      await client.query('DELETE FROM "Field" WHERE "id" = $1', [fieldId]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('COMMIT');
    };

    const results = await Promise.allSettled([step(a, templateB.second.id), step(b, templateA.second.id)]);
    const errors = results.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));

    // Never a deadlock (40P01): the one that would wait out of order gives way at once.
    expect(errors.join('\n')).not.toMatch(/deadlock/i);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('ST_DIRECT_LINK_LOCK:busy');
  });
});

/* -------------------------------------------------------------------------- */
/*                   A2-30 review: the field cap on every route               */
/* -------------------------------------------------------------------------- */

const addTextFields = async (envelopeId: string, recipientId: number, count: number) => {
  const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId } });

  await prisma.field.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      envelopeId,
      envelopeItemId: item.id,
      recipientId,
      type: FieldType.TEXT,
      page: 1,
      positionX: new Prisma.Decimal(index % 90),
      positionY: new Prisma.Decimal(10),
      width: new Prisma.Decimal(5),
      height: new Prisma.Decimal(2),
      customText: '',
      inserted: false,
    })),
  });

  return item;
};

test('[A2-30 review] parallel adds cannot go past the cap together', async () => {
  const { template, recipientId } = await seedLinkedTemplate();
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: template.userId } });
  const item = await addTextFields(template.id, recipientId, 600);
  const before = await prisma.field.count({ where: { envelopeId: template.id } });

  const add = async () =>
    await createEnvelopeFields({
      userId: owner.id,
      teamId: template.teamId,
      id: { type: 'envelopeId', id: template.id },
      fields: Array.from({ length: 300 }, (_, index) => ({
        type: FieldType.TEXT,
        envelopeItemId: item.id,
        recipientId,
        page: 1,
        positionX: index % 90,
        positionY: 40,
        width: 5,
        height: 2,
      })),
      requestMetadata: { requestMetadata: {}, source: 'app', auth: null },
    });

  // Each call alone fits (600 + 300 <= 1000); before the fix all three passed the early count.
  const results = await Promise.allSettled([add(), add(), add()]);
  const refused = results.filter((result) => result.status === 'rejected');

  for (const result of refused) {
    expect(String((result as PromiseRejectedResult).reason)).toContain(FIELD_LIMIT_MESSAGE);
  }

  const after = await prisma.field.count({ where: { envelopeId: template.id } });
  expect(after).toBeLessThanOrEqual(MAX_FIELDS_PER_ENVELOPE);
  expect(after).toBe(before + 300 * (results.length - refused.length));
  expect(refused.length).toBe(2);
});

test('[A2-30 review] one save cannot remove more than the cap from an oversized template', async () => {
  const { template, recipientId, first, second } = await seedLinkedTemplate();
  await addTextFields(template.id, recipientId, MAX_FIELDS_PER_ENVELOPE + 500);
  const before = await prisma.field.count({ where: { envelopeId: template.id } });

  const keep = [first, second].map((field) => ({
    id: field.id,
    envelopeItemId: field.envelopeItemId,
    type: field.type,
    recipientId: field.recipientId,
    pageNumber: field.page,
    pageX: Number(field.positionX),
    pageY: Number(field.positionY),
    pageWidth: Number(field.width),
    pageHeight: Number(field.height),
  }));

  // Before the fix only the list size (2) was checked, and the save removed 1500 fields at once.
  await expect(
    setFieldsForTemplate({
      userId: template.userId,
      teamId: template.teamId,
      id: { type: 'envelopeId', id: template.id },
      fields: keep,
    }),
  ).rejects.toThrow(FIELD_REMOVAL_LIMIT_MESSAGE);

  expect(await prisma.field.count({ where: { envelopeId: template.id } })).toBe(before);
});

test('[A2-39 review] the retry sweep never resends a purge notice stored in the old full form', async () => {
  const { user, team } = await seedUser();

  const webhook = await prisma.webhook.create({
    data: {
      webhookUrl: 'https://127.0.0.1:9/f6-never-called',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_PURGED],
      enabled: true,
      userId: user.id,
      teamId: team.id,
    },
  });

  const oldCall = await prisma.webhookCall.create({
    data: {
      url: webhook.webhookUrl,
      event: WebhookTriggerEvents.DOCUMENT_PURGED,
      status: WebhookCallStatus.FAILED,
      requestBody: {
        event: 'DOCUMENT_PURGED',
        payload: { id: 1, title: 'Old contract', recipients: [{ email: 'old@example.com' }] },
      },
      responseCode: 500,
      webhookId: webhook.id,
      attempt: 1,
      nextAttemptAt: new Date(Date.now() - 1000),
    },
  });

  await runRetrySweep({ payload: {}, io: fakeIo() });

  const after = await prisma.webhookCall.findUniqueOrThrow({ where: { id: oldCall.id } });
  expect(after.nextAttemptAt).toBeNull();

  const queued = await prisma.backgroundJob.count({
    where: { jobId: 'internal.execute-webhook', payload: { path: ['retryOfCallId'], equals: oldCall.id } },
  });
  expect(queued).toBe(0);
});
