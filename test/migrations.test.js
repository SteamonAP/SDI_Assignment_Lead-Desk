import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, migrate } from "../server/db.js";

const MIG = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "server",
  "migrations",
);

function applyFiles(db, files) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const mark = db.prepare(
    "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
  );
  for (const f of files) {
    db.exec(readFileSync(join(MIG, f), "utf8"));
    mark.run(f, new Date().toISOString());
  }
}

function seedOneNote(db) {
  db.prepare(
    "INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)",
  ).run(1, "u", "u@test.example", "member", "sales");
  db.prepare(
    "INSERT INTO leads (id, name, email, message, team) VALUES (?, ?, ?, ?, ?)",
  ).run(1, "L", "l@test.example", "m", "sales");
  db.prepare(
    "INSERT INTO notes (lead_id, author_id, body) VALUES (?, ?, ?)",
  ).run(1, 1, "existing note");
}

test("a repair migration backfills notes on an already-migrated database", () => {
  const db = openDb(":memory:");
  try {
    applyFiles(db, ["001_init.sql", "002_notes.sql", "003_notes_content.sql"]);
    seedOneNote(db);

    assert.equal(
      db.prepare("SELECT content FROM notes WHERE id = 1").get().content,
      null,
    );
    migrate(db);
    assert.equal(
      db.prepare("SELECT content FROM notes WHERE id = 1").get().content,
      "existing note",
    );
  } finally {
    db.close();
  }
});
