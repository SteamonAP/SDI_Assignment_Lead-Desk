-- 003 backfilled using the wrong predicate (content IS NOT NULL right after ADD COLUMN),
-- so existing notes kept a NULL content. Copy body across wherever content is still missing.
UPDATE notes SET content = body WHERE content IS NULL;