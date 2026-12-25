-- Support the per-lead notes count, team scoping, and date-range scans.
CREATE INDEX IF NOT EXISTS notes_lead_id_idx   ON notes (lead_id);
CREATE INDEX IF NOT EXISTS leads_team_idx      ON leads (team);
CREATE INDEX IF NOT EXISTS leads_created_at_idx ON leads (created_at);