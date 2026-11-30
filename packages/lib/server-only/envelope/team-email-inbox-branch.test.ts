import type { DB } from '@documenso/prisma/generated/types';
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { describe, expect, it } from 'vitest';

import { teamEmailInboxBranch } from './team-email-inbox-branch';

const db = new Kysely<DB>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (k) => new PostgresIntrospector(k),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

const compile = () =>
  db
    .selectFrom('Envelope')
    .select('Envelope.id')
    .where((eb) => teamEmailInboxBranch(eb, 'inbox@team.example'))
    .compile();

describe('teamEmailInboxBranch (A2-8)', () => {
  it('admits only sent documents, never drafts or templates', () => {
    const { sql } = compile();

    expect(sql).toContain(`"Envelope"."type" = 'DOCUMENT'`);
    expect(sql).toContain(`"Envelope"."status" != 'DRAFT'`);
  });

  it('matches the team email recipient row and skips rows the mailbox owner deleted', () => {
    const { sql, parameters } = compile();

    expect(sql).toContain(`"Recipient"."envelopeId" = "Envelope"."id"`);
    expect(sql).toContain(`"Recipient"."documentDeletedAt" is null`);
    expect(parameters).toEqual(['inbox@team.example']);
  });
});
