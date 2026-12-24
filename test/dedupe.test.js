import { test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer } from "./helpers.js";

test("the same submission id does not create a duplicate lead or email", async () => {
  const t = await startTestServer();
  try {
    const payload = {
      name: "Dup",
      email: "dup@mail.example",
      message: "Hi",
      submission_id: "sub-abc-123",
    };

    await Promise.all([
      t.request("/api/leads", { method: "POST", body: payload }),
      t.request("/api/leads", { method: "POST", body: payload }),
    ]);

    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 1);
    assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n, 1);
  } finally {
    await t.close();
  }
});
