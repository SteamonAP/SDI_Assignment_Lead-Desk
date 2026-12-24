import { test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, addUser } from "./helpers.js";

function addLead(db, { name, team }) {
  return db
    .prepare(
      "INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)",
    )
    .run(name, `${name.toLowerCase()}@mail.example`, "Hi", team)
    .lastInsertRowid;
}

test("a sales manager sees only sales leads", async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 2, role: "manager", team: "sales" });
    addLead(t.db, { name: "SalesLead", team: "sales" });
    addLead(t.db, { name: "AccountsLead", team: "accounts" });

    const res = await t.request("/api/leads", { userId: 2 });
    assert.deepEqual([...new Set(res.body.map((l) => l.team))], ["sales"]);
  } finally {
    await t.close();
  }
});

test("a sales member cannot reach an accounts lead by id", async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 4, role: "member", team: "sales" });
    const id = addLead(t.db, { name: "AccountsLead", team: "accounts" });

    assert.equal(
      (await t.request(`/api/leads/${id}`, { userId: 4 })).status,
      404,
    );
    assert.equal(
      (
        await t.request(`/api/leads/${id}/notes`, {
          method: "POST",
          userId: 4,
          body: { text: "x" },
        })
      ).status,
      404,
    );
  } finally {
    await t.close();
  }
});
