import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, migrate } from "../server/db.js";
import { createApp } from "../server/app.js";
import { createMailer } from "../server/lib/mailer.js";
import { listen } from "./helpers.js";

test("the day count survives requests handled by another instance", async () => {
  const db = openDb(":memory:");
  migrate(db);

  const a = await listen(
    createApp({ db, mailer: createMailer(db, { delayMs: 1 }) }),
  );
  let b;
  try {
    b = await listen(
      createApp({ db, mailer: createMailer(db, { delayMs: 1 }) }),
    );

    await a.request("/api/leads", {
      method: "POST",
      body: { name: "A", email: "a@mail.example", message: "Hi" },
    });

    const stats = await b.request("/api/stats");
    assert.equal(stats.body.leadsToday, 1);
  } finally {
    if (b) await b.close();
    await a.close();
    db.close();
  }
});
