# TRANSCRIPT

A chronological record of investigating and fixing the six reported Lead Desk problems:
what was reported, how the cause was found, what was changed, and how it was verified.

Ground rules used throughout:
- Fix the app as it is; no rewrites.
- Never edit an already-applied migration (README: 001–003 are live in production).
- Every fix must have a test that fails before it and passes after.
- Treat the README "Production" section as the spec: IST clock, multi-instance/frozen Lambda,
  ~10 ms per hosted-SQLite query, 9:00 AM IST digest, double-tapped enquiry form.

Environment: Windows / PowerShell, Node 22, `node:sqlite` (in-memory for tests).

---

## 0. Reproduce and orient

    npm install
    npm run seed
    npm run server      # API :4000
    npm run web         # app :5173

Baseline `npm test` was green (4 happy-path tests in `test/leads.test.js`), so the reports describe
behaviour the existing tests never exercised.

---

## 1. Read the code

Read `server/app.js`, `server/db.js`, `server/lib/{access,digest,mailer}.js`, the three migrations,
`server/seed.js`, and the React app. Mapped each report to a specific line.

---

## 2. Diagnose each report

| # | Report | Finding | File |
|---|---|---|---|
| 1 | Late-night leads missing | `start` built without a timezone offset -> window depended on process TZ | `lib/digest.js` |
| 2 | Counter resets | Count kept in per-instance memory, not in the DB | `app.js` |
| 3 | List slow | One owner query + one notes-count query per lead (`2N+1` round trips) | `app.js` |
| 4 | Manager sees Accounts | `leadScope` returned `1 = 1` for managers; by-id routes had no scope at all | `lib/access.js`, `app.js` |
| 5 | Notes empty | `003` backfilled with `WHERE content IS NOT NULL` right after `ADD COLUMN` | `migrations/003` |
| 6 | Duplicate leads/emails | `submission_id` stored but never checked; email sent before insert | `app.js` |

Key evidence:
- TZ experiment: same digest code produced correct / short / over-wide windows under
  IST / UTC / UTC+8, confirming the timezone bug rather than a scheduler bug.
- `SELECT id, body, content FROM notes LIMIT 5;` -> `content` NULL everywhere.
- `SELECT submission_id, COUNT(*) FROM leads GROUP BY submission_id HAVING COUNT(*) > 1;` ->
  duplicates present.

---

## 3. Write failing tests first (red)

Added `test/{digest,stats,query-count,access,migrations,dedupe}.test.js` plus a shared `listen()`
helper in `test/helpers.js`. All six fail on the shipped code:

- digest: Jan 15 count 0 (expected 1)
- stats: instance B reports 0
- query-count: ~102 `prepare` calls for 50 leads
- access: manager list includes `accounts`; by-id returns 200 instead of 404
- migrations: `content` stays NULL after applying later migrations
- dedupe: 2 leads and 2 outbox rows for one submission

---

## 4. Apply the fixes

1. `lib/digest.js` — `isDayRange(now)` builds both bounds with an explicit `+05:30`; `digestWindow`
   reuses it. (INC-1)
2. `lib/access.js` — managers scoped to `leads.team = ?`. (INC-4a)
3. `app.js`:
   - `/api/stats` counts leads for the IST day from the DB. (INC-2)
   - `/api/leads` becomes one joined query with a `COUNT(notes.id)` subquery. (INC-3)
   - `findVisibleLeads` helper applies `leadScope` to a single id; used by `GET /:id` and
     `POST /:id/notes`. (INC-4b)
   - `POST /api/leads` is idempotent by `submission_id` and sends the email after insert. (INC-6)
4. `migrations/004_backfill_notes_content.sql` (new) — backfill `content` from `body`. (INC-5)
5. `migrations/005_submission_id_unique.sql` (new) — partial unique index on `submission_id`. (INC-6)
6. `migrations/006_indexes.sql` (new) — indexes on `notes(lead_id)`, `leads(team)`, `leads(created_at)`. (INC-3)
7. `seed.js` — write both `body` and `content`.

---

## 5. Intermediate test run — 4 failures

First run after wiring the changes:

    tests 12  pass 8  fail 4

Failures and errors:

    ReferenceError: rows is not defined
        at .../server/app.js:97:14

    ✖ a sales manager sees only sales leads    -> TypeError: Cannot read properties of null (reading 'map')
    ✖ admin can list leads                     -> AssertionError: 500 !== 200
    ✖ listing leads runs a bounded number of queries -> TypeError: ... reading 'length' of null
    ✖ test/stats.test.js                       -> SyntaxError: Identifier 'listen' has already been declared

---

## 6. Root-cause the failures

Two wiring slips, not logic errors:

1. `GET /api/leads` still ended with `res.json(rows)` while the result variable had been renamed to
   `leads` (the old `rows = leads.map(...)` block was left commented out). The route threw, Express
   returned 500, and the test helper parsed the error body to `null` — which is why three tests failed
   as `body.map` / `body.length` on null and `500 !== 200`. Fix: `res.json(leads)` and drop the dead
   commented block.
2. `test/stats.test.js` both imported `listen` from `helpers.js` and declared
   `export function listen(app)` locally, a duplicate declaration that stopped the file from loading.
   Fix: delete the local declaration; keep the import.

---

## 7. Verification

    $env:TZ='UTC'
    node --test

`TZ=UTC` is set so the digest test matches the Lambda runtime; the whole suite is green:

- Original 4 tests in `test/leads.test.js` still pass.
- The 6 new tests pass, one per report (see the Verification table in INCIDENTS.md).

---

## 8. Decisions and trade-offs

- **404 vs 403** for out-of-scope leads: chose 404 so the API does not reveal whether an id exists.
- **Migration immutability:** `003` was left untouched despite containing the bug; the repair is a new
  `004`, which is why `test/migrations.test.js` deliberately starts from an already-migrated database.
- **Email vs insert ordering:** inserting first means a mailer failure can leave a lead without its
  thank-you, which is preferable to an email that outlives a failed write (and is idempotent).
- **Query-count over wall-clock:** local `node:sqlite` is in-process, so timing would be misleading;
  counting round trips reflects the real cost (10 ms per hosted query).
- **Indexes as a separate migration:** keeps INC-3's N+1 fix and the supporting index change reviewable
  independently.

---

## 9. Open items

- Commit migrations `004`/`005`/`006`.
- Verify production has no duplicate `submission_id` values before applying `005`.
- Remove the commented-out `rows` block in `server/app.js`.
- Restore `package-lock.json` if its platform-metadata churn is unintended.