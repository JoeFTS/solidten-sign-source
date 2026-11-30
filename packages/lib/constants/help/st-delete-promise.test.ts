import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Solid Ten Sign (A2-15): deleting an account, an organisation or a team (without a transfer)
 * keeps sent, rejected and completed documents for the people who received them
 * (orphan-envelopes.ts moves them to the deleted-account service team). The texts must not promise
 * that those documents are deleted.
 */
const DIALOGS_DIR = path.resolve(__dirname, '../../../../apps/remix/app/components/dialogs');

const read = (file: string) => readFileSync(path.join(DIALOGS_DIR, file), 'utf8').replace(/\s+/g, ' ');

const FALSE_PROMISES = [
  'including completed documents',
  'all of your completed documents',
  'Delete all documents',
  'teams, documents, and all other resources will be deleted',
  // A2-15 review: still untrue after the first rewording.
  'all its contents',
  'all documents will be orphaned',
  'Documents you have sent are not deleted',
  'still out for signing, rejected or completed) are not deleted',
  'kept so that the people who received them can still open them',
];

const FAQ_FILE = path.resolve(__dirname, 'faq.ts');

const readFaqAnswer = () => {
  const text = readFileSync(FAQ_FILE, 'utf8');
  const start = text.indexOf("id: 'delete-account-or-team'");
  expect(start).toBeGreaterThan(-1);

  return text.slice(start, text.indexOf('relatedSlug', start)).replace(/\s+/g, ' ');
};

/** What each text must say, because the code does it (orphan-envelopes.ts, delete-user.ts, the qr_ branch). */
const MUST_SAY: Record<string, RegExp[]> = {
  'account-delete-dialog.tsx': [
    /out for signing are cancelled/,
    /not told/,
    /share links stop working/,
    /pass to the organisation owner/,
  ],
  'team-delete-dialog.tsx': [/out for signing are cancelled/, /not told/, /share links stop working/],
  'organisation-delete-dialog.tsx': [/out for signing are cancelled/, /not told/, /share links stop working/],
  'admin-user-delete-dialog.tsx': [/out for signing are cancelled/, /not told/, /pass to the organisation owner/],
  // A2-24 review note 4: the admin delete erases a completed document's audit trail too.
  'admin-document-delete-dialog.tsx': [/completed documents included/, /whole audit log are erased/],
  'admin-organisation-delete-dialog.tsx': [
    /out for signing are cancelled/,
    /not told/,
    /Drafts and templates are deleted/,
  ],
};

describe('A2-15: delete texts state what the delete really does', () => {
  for (const [file, claims] of Object.entries(MUST_SAY)) {
    it(`${file} makes no false promise and states what happens`, () => {
      const text = read(file);

      for (const promise of FALSE_PROMISES) {
        expect(text).not.toContain(promise);
      }

      for (const claim of claims) {
        expect(text).toMatch(claim);
      }
    });
  }

  it('the Help FAQ entry makes no false promise and states what happens', () => {
    const text = readFaqAnswer();

    for (const promise of FALSE_PROMISES) {
      expect(text).not.toContain(promise);
    }

    for (const claim of [
      /out for signing are cancelled/,
      /not told/,
      /share links stop working/,
      /pass to the organisation owner/,
    ]) {
      expect(text).toMatch(claim);
    }
  });
});
