-- Solid Ten Sign (A2-30 review): the direct link checks (20261123120000, 20261124090000,
-- 20261124090100, 20261124150000) took ONE advisory lock, (1937, 1), shared by every template of
-- every team. A big field save on one template made every other team's template save wait.
--
-- This migration changes only the lock key. Each check now locks the template it looks at:
-- key (1937, hashtext(template id)). Every refusal, message, early return and query of the three
-- lock-taking functions is unchanged (they are copied from 20261124150000 with only the lock line
-- replaced). Two checks on the same template still wait for each other, so the write-skew races
-- the lock was added for (field removal vs link on, role change vs link on, two removals) stay
-- closed. Checks on different templates no longer wait for each other. A hashtext collision only
-- puts two templates in one queue, as before for all of them.
--
-- No deadlock between these locks: a transaction WAITS only for a key higher than every key of
-- this class it already holds (classic ordered locking, so no wait cycle can form). A key that is
-- lower than one it holds (a rare transaction that touches two direct-link templates in the
-- "wrong" order) is only TRIED; when another transaction holds it, the check fails with
-- SQLSTATE 40001 (serialization failure, "ST_DIRECT_LINK_LOCK:busy"), the transaction rolls back
-- and nothing is written. A link moved to another template locks both, lower key first.
--
-- Additive: two new functions, three functions replaced. No table, trigger or data change.

-- The lock key of a template as pg_locks shows it (objid is an unsigned 32-bit number).
CREATE OR REPLACE FUNCTION "st_direct_link_lock_key"("templateId" text) RETURNS bigint AS $$
  SELECT hashtext("templateId")::bigint & 4294967295;
$$ LANGUAGE sql IMMUTABLE;

-- Review r6: the common cases (key free, or already held by this transaction) cost one try and no
-- read of pg_locks. pg_locks (a copy of the whole cluster lock table) is read only when another
-- transaction holds the key, to choose between waiting and giving way.
CREATE OR REPLACE FUNCTION "st_direct_link_lock"("templateId" text) RETURNS void AS $$
DECLARE
  wanted bigint := "st_direct_link_lock_key"("templateId");
  held_max bigint;
BEGIN
  -- Free, or already ours (transaction advisory locks are re-entrant): done, no wait, no scan.
  IF pg_try_advisory_xact_lock(1937, hashtext("templateId")) THEN
    RETURN;
  END IF;

  -- Busy in another transaction: wait only if this key is above every key we hold.
  SELECT max(l."objid"::bigint) INTO held_max
  FROM pg_locks l
  WHERE l."locktype" = 'advisory' AND l."pid" = pg_backend_pid() AND l."classid" = 1937
    AND l."objsubid" = 2 AND l."granted";

  IF held_max IS NULL OR wanted > held_max THEN
    PERFORM pg_advisory_xact_lock(1937, hashtext("templateId"));
    RETURN;
  END IF;

  RAISE EXCEPTION 'ST_DIRECT_LINK_LOCK:busy' USING ERRCODE = '40001';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "st_direct_link_keeps_fixed_signature"() RETURNS trigger AS $$
DECLARE
  link_recipient_id integer;
  signer RECORD;
BEGIN
  IF NOT "st_field_is_fixed_signature"(OLD."type", OLD."fieldMeta"::jsonb) THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "TemplateDirectLink" l
    JOIN "Envelope" e ON e."id" = l."envelopeId"
    WHERE l."envelopeId" = OLD."envelopeId" AND e."type" = 'TEMPLATE'
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM "st_direct_link_lock"(OLD."envelopeId");

  SELECT l."directTemplateRecipientId" INTO link_recipient_id
  FROM "TemplateDirectLink" l
  JOIN "Envelope" e ON e."id" = l."envelopeId"
  WHERE l."envelopeId" = OLD."envelopeId" AND l."enabled" AND e."type" = 'TEMPLATE';

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT r."id", r."name", r."email" INTO signer
  FROM "Recipient" r
  WHERE r."id" = OLD."recipientId" AND r."envelopeId" = OLD."envelopeId" AND r."role" = 'SIGNER';

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Field" f
    WHERE f."recipientId" = signer."id" AND "st_field_is_fixed_signature"(f."type", f."fieldMeta"::jsonb)
  ) THEN
    RETURN NULL;
  END IF;

  RAISE EXCEPTION 'ST_DIRECT_LINK_FIXED_SIGNATURE:%',
    CASE WHEN signer."id" = link_recipient_id THEN 'direct' ELSE COALESCE(NULLIF(signer."name", ''), signer."email") END
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "st_direct_link_signer_stays"() RETURNS trigger AS $$
DECLARE
  current_role text;
BEGIN
  IF OLD."role"::text <> 'SIGNER' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."role"::text = 'SIGNER' THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "TemplateDirectLink" l
    WHERE l."directTemplateRecipientId" = OLD."id" AND l."envelopeId" = OLD."envelopeId"
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM "st_direct_link_lock"(OLD."envelopeId");

  IF NOT EXISTS (
    SELECT 1 FROM "TemplateDirectLink" l
    JOIN "Envelope" e ON e."id" = l."envelopeId"
    WHERE l."directTemplateRecipientId" = OLD."id" AND l."envelopeId" = OLD."envelopeId" AND l."enabled"
      AND e."type" = 'TEMPLATE'
  ) THEN
    RETURN NULL;
  END IF;

  SELECT r."role"::text INTO current_role FROM "Recipient" r WHERE r."id" = OLD."id";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_SIGNER:removed' USING ERRCODE = 'P0001';
  END IF;

  IF current_role <> 'SIGNER' THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_SIGNER:role' USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "st_direct_link_enable_guard"() RETURNS trigger AS $$
DECLARE
  link RECORD;
  signer_role text;
BEGIN
  IF NOT NEW."enabled" THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."enabled"
     AND OLD."directTemplateRecipientId" = NEW."directTemplateRecipientId"
     AND OLD."envelopeId" = NEW."envelopeId" THEN
    RETURN NULL;
  END IF;

  -- A link moved to another template locks both templates, lower key first.
  IF TG_OP = 'UPDATE' AND OLD."envelopeId" <> NEW."envelopeId"
     AND "st_direct_link_lock_key"(OLD."envelopeId") < "st_direct_link_lock_key"(NEW."envelopeId") THEN
    PERFORM "st_direct_link_lock"(OLD."envelopeId");
    PERFORM "st_direct_link_lock"(NEW."envelopeId");
  ELSIF TG_OP = 'UPDATE' AND OLD."envelopeId" <> NEW."envelopeId" THEN
    PERFORM "st_direct_link_lock"(NEW."envelopeId");
    PERFORM "st_direct_link_lock"(OLD."envelopeId");
  ELSE
    PERFORM "st_direct_link_lock"(NEW."envelopeId");
  END IF;

  -- The link as it is now, at commit: it may have been turned off or deleted since.
  SELECT l."id", l."enabled", l."envelopeId", l."directTemplateRecipientId" INTO link
  FROM "TemplateDirectLink" l
  JOIN "Envelope" e ON e."id" = l."envelopeId"
  WHERE l."id" = NEW."id" AND e."type" = 'TEMPLATE';

  IF NOT FOUND OR NOT link."enabled" THEN
    RETURN NULL;
  END IF;

  SELECT r."role"::text INTO signer_role
  FROM "Recipient" r
  WHERE r."id" = link."directTemplateRecipientId" AND r."envelopeId" = link."envelopeId";

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_ENABLE:missing' USING ERRCODE = 'P0001';
  END IF;

  IF signer_role <> 'SIGNER' THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_ENABLE:role' USING ERRCODE = 'P0001';
  END IF;

  IF TG_OP = 'UPDATE' AND NOT EXISTS (
    SELECT 1 FROM "Field" f
    WHERE f."recipientId" = link."directTemplateRecipientId"
      AND "st_field_is_fixed_signature"(f."type", f."fieldMeta"::jsonb)
  ) THEN
    RAISE EXCEPTION 'ST_DIRECT_LINK_ENABLE:signature' USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
