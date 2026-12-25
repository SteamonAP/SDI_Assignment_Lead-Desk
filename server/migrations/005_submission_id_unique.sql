-- Stop a repeated form submission from creating a second lead.
-- Partial index so legacy/seed rows with NULL submission_id stay allowed.
CREATE UNIQUE INDEX IF NOT EXISTS leads_submission_id_unique
  ON leads (submission_id) WHERE submission_id IS NOT NULL;