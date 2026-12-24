import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, migrate } from "../server/db.js";
import { createApp } from "../server/app.js";
import { createMailer } from "../server/lib/mailer.js";
import { addUser, listen } from "./helpers.js";

test("listing leads runs a bounded number of queries, not one per lead", async () => {
  const db = openDb(":memory:");
  migrate(db);
  addUser(db, { id: 1, role: "admin", team: "sales" });

  const insert = db.prepare(
    "INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (let i = 0; i < 50; i += 1) {
    insert.run(
      `Lead ${i}`,
      `lead${i}@mail.example`,
      "Hello",
      "sales",
      new Date().toISOString(),
    );
  }

  let queries = 0;
  const countingDb = new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare")
        return (sql) => {
          queries += 1;
          return target.prepare(sql);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const app = await listen(
    createApp({ db: countingDb, mailer: createMailer(db, { delayMs: 1 }) }),
  );
  try {
    const res = await app.request("/api/leads", { userId: 1 });

    assert.equal(res.body.length, 50);
    assert.ok(
      queries <= 6,
      `expected a constant number of queries, got ${queries}`,
    );
  } finally {
    await app.close();
  }
});
