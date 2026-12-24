import { test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers.js";

test("digest covers the whole IST day, including just after midnight IST", async () => {
  const t = await startTestServer({
    clock: () => new Date("2025-01-16T03:30:00.000Z"),
  }); // 09:00 IST
  try {
    // 2025-01-15 00:15 IST == 2025-01-14T18:45:00Z
    t.db
      .prepare(
        "INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        "Midnight Lead",
        "midnight@mail.example",
        "Hi",
        "sales",
        "2025-01-14T18:45:00.000Z",
      );

    const res = await t.request("/api/internal/digest", { method: "POST" });

    assert.equal(res.status, 200);
    assert.equal(res.body.date, "2025-01-15");
    assert.equal(res.body.count, 1);
  } finally {
    await t.close();
  }
});
