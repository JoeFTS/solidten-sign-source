import fs from 'node:fs';
import path from 'node:path';

import { editWebhook } from '@documenso/lib/server-only/webhooks/edit-webhook';
import { isWebhookCreatorStillAllowed } from '@documenso/lib/server-only/webhooks/webhook-creator-access';
import { prisma } from '@documenso/prisma';
import { FieldType, Prisma, TeamMemberRole, WebhookTriggerEvents } from '@documenso/prisma/client';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedDirectTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';
import pg from 'pg';

/**
 * Solid Ten Sign: regression tests for the fix-up round f7 (review r6, 11/24).
 * Database only: each test runs SQL on its own connections or calls the server code directly.
 *
 * A2-30 review 2: `st_direct_link_lock` reads `pg_locks` only when the key is busy. A save that
 * checks many rows of one template no longer copies the cluster lock table once per row.
 */

test.describe.configure({ mode: 'serial' });

const MIGRATION_FILE = path.join(
  __dirname,
  '../../../prisma/migrations/20261124160000_st_direct_link_lock_per_template/migration.sql',
);

/** The helper as the migration defines it (read from the file, so the test checks the real SQL). */
const migrationLockFunction = () => {
  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  const match = sql.match(
    /CREATE OR REPLACE FUNCTION "st_direct_link_lock"\("templateId" text\)[\s\S]*?\$\$ LANGUAGE plpgsql;/,
  );

  if (!match) {
    throw new Error('st_direct_link_lock not found in the migration');
  }

  return match[0];
};

/** f6's first version of the helper: it read the whole pg_locks view on every call. */
const F6_LOCK_FUNCTION = `
CREATE OR REPLACE FUNCTION "st_direct_link_lock"("templateId" text) RETURNS void AS $$
DECLARE
  wanted bigint := "st_direct_link_lock_key"("templateId");
  held_max bigint;
  held_already boolean;
BEGIN
  SELECT max(l."objid"::bigint), coalesce(bool_or(l."objid"::bigint = wanted), false)
    INTO held_max, held_already
  FROM pg_locks l
  WHERE l."locktype" = 'advisory' AND l."pid" = pg_backend_pid() AND l."classid" = 1937
    AND l."objsubid" = 2 AND l."granted";
  IF held_already THEN RETURN; END IF;
  IF held_max IS NULL OR wanted > held_max THEN
    PERFORM pg_advisory_xact_lock(1937, hashtext("templateId"));
    RETURN;
  END IF;
  IF NOT pg_try_advisory_xact_lock(1937, hashtext("templateId")) THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_LOCK:busy' USING ERRCODE = '40001';
  END IF;
END;
$$ LANGUAGE plpgsql;`;

const connect = async () => {
  const url = process.env.NEXT_PRIVATE_DATABASE_URL;

  if (!url) {
    throw new Error('needs NEXT_PRIVATE_DATABASE_URL');
  }

  const client = new pg.Client({ connectionString: url, statement_timeout: 120_000 });
  await client.connect();

  return client;
};

/** A V2 template, link on, whose direct signer has `count + 1` unconditional signature fields. */
const seedTemplateWithSignatures = async (count: number) => {
  const { user, team } = await seedUser();
  const template = await seedDirectTemplate({
    title: `f7 ${Date.now()}`,
    userId: user.id,
    teamId: team.id,
    internalVersion: 2,
  });

  if (!template.directLink) {
    throw new Error('no direct link');
  }

  const recipientId = template.directLink.directTemplateRecipientId;
  const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: template.id } });

  await prisma.field.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      envelopeId: template.id,
      envelopeItemId: item.id,
      recipientId,
      type: FieldType.SIGNATURE,
      page: 1,
      positionX: new Prisma.Decimal(1 + (index % 90)),
      positionY: new Prisma.Decimal(1 + Math.floor(index / 90)),
      width: new Prisma.Decimal(5),
      height: new Prisma.Decimal(2),
      customText: '',
      inserted: false,
    })),
  });

  const fields = await prisma.field.findMany({
    where: { envelopeId: template.id, recipientId, type: FieldType.SIGNATURE },
    select: { id: true },
    orderBy: { id: 'asc' },
  });

  // Keep the first signature field, so the deletes are allowed and every row runs the full check.
  return { templateId: template.id, deleteIds: fields.slice(1).map((field) => field.id) };
};

/** Deletes the fields in one transaction and returns the time of the commit (the deferred checks). */
const timedDelete = async (client: pg.Client, ids: number[]) => {
  await client.query('BEGIN');
  await client.query('DELETE FROM "Field" WHERE "id" = ANY($1::int[])', [ids]);

  const startedAt = performance.now();
  await client.query('COMMIT');

  return Math.round(performance.now() - startedAt);
};

test('[A2-30 review 2] a save that checks many rows of one template no longer reads pg_locks per row', async () => {
  test.setTimeout(300_000);

  const runner = await connect();
  // Another session holds 2000 unrelated advisory locks, as a busy server holds many locks.
  // A read of pg_locks copies all of them, so a per-row read shows in the time.
  const crowd = await connect();
  const results: Array<{ version: string; rows: number; ms: number }> = [];

  try {
    await crowd.query('SELECT count(pg_advisory_lock(1938, g)) FROM generate_series(1, 2000) g');

    for (const version of ['f6 (pg_locks on every row)', 'f7 (try first)'] as const) {
      await runner.query(version.startsWith('f6') ? F6_LOCK_FUNCTION : migrationLockFunction());

      for (const rows of [500, 1000]) {
        const { deleteIds } = await seedTemplateWithSignatures(rows);
        expect(deleteIds).toHaveLength(rows);

        results.push({ version, rows, ms: await timedDelete(runner, deleteIds) });
      }
    }
  } finally {
    // Always leave the migration's helper in place, and release the crowd.
    await runner.query('ROLLBACK').catch(() => {});
    await runner.query(migrationLockFunction());
    await crowd.query('SELECT pg_advisory_unlock_all()').catch(() => {});
    await runner.end();
    await crowd.end();
  }

  console.log('[A2-30 review 2] commit time of one delete of N signature fields on one linked template:');

  for (const result of results) {
    console.log(`  ${result.version.padEnd(28)} ${String(result.rows).padStart(5)} rows  ${result.ms} ms`);
  }

  const time = (version: string, rows: number) =>
    results.find((result) => result.version.startsWith(version) && result.rows === rows)?.ms ?? Number.NaN;

  // The try-first helper does no lock-table copy at all here (the key is free, then ours).
  expect(time('f7', 1000)).toBeLessThan(time('f6', 1000) / 3);
  expect(time('f7', 500)).toBeLessThan(time('f6', 500) / 3);
});

test('[A2-30 review 2] a key this transaction holds is re-taken at once; a transaction that holds no key waits', async () => {
  const a = await connect();
  const b = await connect();

  try {
    // Free key, then the same key again in the same transaction: both calls return at once.
    await a.query('BEGIN');
    await a.query(`SELECT "st_direct_link_lock"('f7-template-x')`);
    await a.query(`SELECT "st_direct_link_lock"('f7-template-x')`);

    const held = await a.query(
      `SELECT count(*)::int AS n FROM pg_locks WHERE "locktype" = 'advisory' AND "pid" = pg_backend_pid()
         AND "classid" = 1937 AND "objsubid" = 2 AND "objid"::bigint = "st_direct_link_lock_key"('f7-template-x')`,
    );
    expect(held.rows[0].n).toBe(1);

    // b holds no key: it may always wait (here it hits its lock timeout, it does not give way).
    await b.query('BEGIN');
    await b.query(`SET LOCAL lock_timeout = '500ms'`);
    await expect(b.query(`SELECT "st_direct_link_lock"('f7-template-x')`)).rejects.toThrow(/lock timeout/);
    await b.query('ROLLBACK');

    await a.query('COMMIT');
  } finally {
    await a.query('ROLLBACK').catch(() => {});
    await b.query('ROLLBACK').catch(() => {});
    await a.end();
    await b.end();
  }
});

/* -------------------------------------------------------------------------- */
/*     A2-14 review 2: only a save of a paused webhook moves its creator      */
/* -------------------------------------------------------------------------- */

test('[A2-14 review 2] an ordinary save by another manager keeps the creator; a save of a paused webhook takes it over', async () => {
  const { user: owner, team } = await seedUser();
  const manager = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MANAGER });

  // A working webhook made by the owner: the manager edits it.
  const working = await prisma.webhook.create({
    data: {
      webhookUrl: 'https://127.0.0.1:9/f7-never-called',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_SENT],
      enabled: true,
      userId: owner.id,
      teamId: team.id,
    },
  });

  await editWebhook({ id: working.id, data: { enabled: false }, userId: manager.id, teamId: team.id });

  const afterEdit = await prisma.webhook.findUniqueOrThrow({ where: { id: working.id } });
  expect(afterEdit.enabled).toBe(false);
  expect(afterEdit.userId).toBe(owner.id);

  // A paused webhook (its creator is now only a MEMBER): the manager's save takes it over.
  const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
  const paused = await prisma.webhook.create({
    data: {
      webhookUrl: 'https://127.0.0.1:9/f7-never-called',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_SENT],
      enabled: true,
      userId: member.id,
      teamId: team.id,
    },
  });
  expect(await isWebhookCreatorStillAllowed(paused)).toBe(false);

  await editWebhook({ id: paused.id, data: { enabled: true }, userId: manager.id, teamId: team.id });

  const afterTakeOver = await prisma.webhook.findUniqueOrThrow({ where: { id: paused.id } });
  expect(afterTakeOver.userId).toBe(manager.id);
  expect(await isWebhookCreatorStillAllowed(afterTakeOver)).toBe(true);

  // A MEMBER cannot save a webhook at all, so cannot take one over.
  await expect(
    editWebhook({ id: paused.id, data: { enabled: false }, userId: member.id, teamId: team.id }),
  ).rejects.toThrow('Webhook not found');
  expect((await prisma.webhook.findUniqueOrThrow({ where: { id: paused.id } })).userId).toBe(manager.id);
});
