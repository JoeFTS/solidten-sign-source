/**
 * Solid Ten: which errors come from the database, and which of those mean "the database cannot
 * take requests now" (DISK-L1). Pure functions with no imports, so app-error.ts can use them.
 * See database-errors.ts for the answers.
 */
/** Prisma: cannot reach, timed out, closed connection, pool timeout, too many connections. */
const UNAVAILABLE_PRISMA_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037']);

/**
 * Postgres SQLSTATE classes: 53 insufficient resources (53100 disk full, 53200 out of memory,
 * 53300 too many connections), 57P0x shutdown and startup, 08 connection exceptions.
 */
const UNAVAILABLE_SQLSTATE = /\b(53\d{3}|57P0[1-4]|08(000|001|003|004|006|P01))\b/;

const UNAVAILABLE_TEXT =
  /No space left on device|could not extend file|could not write to file|Can't reach database server|Server has closed the connection|Connection refused|ECONNREFUSED|ECONNRESET|terminating connection|the database system is (starting up|shutting down|in recovery mode|not yet accepting connections)|Timed out fetching a new connection|too many clients already|out of memory/i;

/**
 * Solid Ten Sign (A2-21): only used to hide internals (isRawDatabaseError), never to decide that
 * the database is down. The bare word SQLSTATE is not proof: a caller can put it in any input.
 */
const RAW_TEXT = /Invalid `prisma\.|prisma\.\w+\.\w+\(\)` invocation|ConnectorError|PostgresError/;

/** A Postgres SQLSTATE of an unavailable class, as a whole error code (not text). */
const UNAVAILABLE_SQLSTATE_CODE = /^(53\d{3}|57P0[1-4]|08(000|001|003|004|006|P01))$/;

type TErrorLike = { name?: unknown; code?: unknown; message?: unknown; cause?: unknown; meta?: unknown };

/** The error and its causes (tRPC and AppError wrap the original), at most a few levels deep. */
const chain = (error: unknown): TErrorLike[] => {
  const result: TErrorLike[] = [];
  let current: unknown = error;

  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    result.push(current as TErrorLike);
    current = (current as TErrorLike).cause;
  }

  return result;
};

const textOf = (error: TErrorLike) => (typeof error.message === 'string' ? error.message : '');

const isPrismaError = (error: TErrorLike) => typeof error.name === 'string' && error.name.startsWith('PrismaClient');

const metaCodeOf = (error: TErrorLike) => {
  const meta = error.meta;

  return typeof meta === 'object' && meta !== null ? (meta as { code?: unknown }).code : undefined;
};

/**
 * Solid Ten Sign (A2-21): an error comes from the database only by its structure: a Prisma error
 * class, a Prisma code (P1234) in error.code (an AppError made from a Prisma error keeps it), or
 * an unavailable-class SQLSTATE in error.code or error.meta.code. Never by its message text: a
 * validation error echoes the caller's input, so text alone let an anonymous visitor mark
 * database writes as failing in /api/health.
 */
const isStructurallyDatabaseError = (error: TErrorLike) =>
  isPrismaError(error) ||
  /^P\d{4}$/.test(String(error.code)) ||
  UNAVAILABLE_SQLSTATE_CODE.test(String(error.code)) ||
  UNAVAILABLE_SQLSTATE_CODE.test(String(metaCodeOf(error)));

const isTextFromDatabase = (error: TErrorLike) => {
  if (error.name === 'PrismaClientValidationError') {
    return false;
  }

  const code = String(error.code);

  return !/^P2\d{3}$/.test(code) || code === 'P2010';
};

export const isDatabaseUnavailableError = (error: unknown): boolean =>
  chain(error).some((entry) => {
    if (entry.name === 'PrismaClientInitializationError') {
      return true;
    }

    if (typeof entry.code === 'string' && UNAVAILABLE_PRISMA_CODES.has(entry.code)) {
      return true;
    }

    // Only database errors, judged by structure (A2-21): an unrelated "out of memory" in, say, PDF
    // work is not a database fault, and text a caller sent is never proof.
    if (!isStructurallyDatabaseError(entry)) {
      return false;
    }

    if (
      UNAVAILABLE_SQLSTATE_CODE.test(String(entry.code)) ||
      UNAVAILABLE_SQLSTATE_CODE.test(String(metaCodeOf(entry)))
    ) {
      return true;
    }

    // Solid Ten Sign (A2-21 review): a validation error prints the query arguments (caller text),
    // and a known request error (P2xxx) has its own code. Their text is never proof, except P2010
    // (a raw query failed), whose text is the database's own message.
    if (!isTextFromDatabase(entry)) {
      return false;
    }

    const text = textOf(entry);

    return UNAVAILABLE_SQLSTATE.test(text) || UNAVAILABLE_TEXT.test(text);
  });

/** A Prisma error, or an error that still carries Prisma's text or code. */
export const isRawDatabaseError = (error: unknown): boolean =>
  chain(error).some(
    (entry) => isPrismaError(entry) || RAW_TEXT.test(textOf(entry)) || /^P\d{4}$/.test(String(entry.code)),
  );

/**
 * Solid Ten Sign (L-3): Prisma's "the row is not there" errors: P2025 (a record to update, delete
 * or find-or-throw does not exist), P2015 and P2018 (a related record not found). They mean the
 * thing was deleted, often a moment before. Not P2003 (a foreign key): it also means "still in
 * use" on a delete, which is not a 404.
 */
const MISSING_RECORD_PRISMA_CODES = new Set(['P2025', 'P2015', 'P2018']);

export const isMissingRecordError = (error: unknown): boolean =>
  chain(error).some((entry) => typeof entry.code === 'string' && MISSING_RECORD_PRISMA_CODES.has(entry.code));

/**
 * Solid Ten Sign (Q-2): Postgres gave up one of two transactions that waited on each other
 * (40P01 deadlock detected) or could not serialise them (40001); Prisma P2034 is the same. Nothing
 * was saved, and the same request usually works a moment later.
 */
const CONFLICT_SQLSTATE = /\b(40P01|40001)\b/;
const CONFLICT_TEXT = /deadlock detected|could not serialize access|write conflict or a deadlock/i;

export const isTransactionConflictError = (error: unknown): boolean =>
  chain(error).some(
    (entry) =>
      entry.code === 'P2034' ||
      entry.code === '40P01' ||
      entry.code === '40001' ||
      metaCodeOf(entry) === '40P01' ||
      metaCodeOf(entry) === '40001' ||
      // Solid Ten Sign (A2-21): the text counts only on a database error, never on caller text.
      (isStructurallyDatabaseError(entry) &&
        (CONFLICT_SQLSTATE.test(textOf(entry)) || CONFLICT_TEXT.test(textOf(entry)))),
  );

/**
 * Solid Ten Sign (A2-21): tRPC's input validation failed (BAD_REQUEST with a ZodError cause). Its
 * message echoes the caller's input, so it is never a database error.
 */
export const isInputValidationError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const { code, cause } = error as { code?: unknown; cause?: unknown };
  const causeName = typeof cause === 'object' && cause !== null ? (cause as { name?: unknown }).name : undefined;

  return code === 'BAD_REQUEST' && causeName === 'ZodError';
};
