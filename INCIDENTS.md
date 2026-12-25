# INCIDENTS

Post-release reports for Lead Desk, with root cause, fix and the test that proves it.
Reference: the "Production" notes in README.md (IST clock, multi-instance/frozen Lambda,
~10 ms per hosted-SQLite query, 9:00 AM IST digest, double-tapped enquiry form,
migrations 001–003 already applied in production).

## How to run the tests

    npm install
    $env:TZ='UTC'      # PowerShell; matches the Lambda runtime (UTC)
    node --test

Every test below fails on the code as originally shipped and passes after the fix.

---

## INC-1 — Late-night leads missing from the morning summary

**Report.** "Leads that come in late at night are missing from the next morning's summary."

**How I found it.** The digest selects leads between two timestamps. I printed the window for a
known "now" and saw that `start` was built from `new Date('YYYY-MM-DDT00:00:00')` with no timezone
offset, while `end` used an explicit `+05:30`. The start bound therefore depended on the process
timezone. I confirmed it by running the same code under different TZ values:

    TZ=Asia/Kolkata  -> window starts 00:00 IST (correct)
    TZ=UTC           -> window starts 05:30 IST (drops 00:00-05:30 IST)
    TZ=Asia/Shanghai -> window starts 21:30 IST the previous day (wrong the other way)

**Cause.** AWS Lambda runs the process in UTC regardless of region, so the README's assumption that
the "Mumbai region" means the process clock is IST was wrong. A lead submitted at 00:15 IST, stored as
`2025-01-14T18:45:00Z`, fell before the UTC window start and was excluded.

**Fix.** `server/lib/digest.js` now builds both bounds with an explicit `+05:30` offset in a shared
`isDayRange(now)` helper, so the window is the IST calendar day no matter what timezone the process
runs in. `digestWindow(now)` reuses it for "yesterday"; `/api/stats` reuses it for "today".
No behavioural change on a correctly-configured IST host; correct everywhere else.

**Test.** `test/digest.test.js` — inserts a lead at `2025-01-14T18:45:00Z` (00:15 IST on Jan 15) and
asserts the Jan 15 digest count is 1. Fails before (count 0), passes after.

---

## INC-2 — "Leads today" counter drops to zero in production

**Report.** "The counter sometimes drops back to zero on the live site but works on the laptop."

**How I found it.** The counter was a plain variable inside the app factory. It is created when the
process starts and only counts submissions handled by that process. The README says Lambda runs
several copies and freezes/shuts down idle ones, so a request can hit a copy with a fresh counter.
Locally there is only one process, which is why it looks fine there.

**Cause.** State that must be shared across instances was held in per-instance memory and was never
derived from persisted data.

**Fix.** `/api/stats` now counts the day's leads with a SQL query over `created_at` for the current
IST day, via the shared `isDayRange` helper. Any instance returns the same number.

**Test.** `test/stats.test.js` — two app instances share one database; a lead is created through
instance A and the day count is read from instance B. Fails before (B reports 0), passes after (1).

---

## INC-3 — Leads list is slow with a few hundred leads

**Report.** "The leads list takes several seconds to load."

**How I found it.** `GET /api/leads` fetched all rows, then looped over them running one owner lookup
and one note-count query per lead. That is up to `2N + 1` round trips; with 400 leads and the README's
~10 ms per hosted query, ~8 seconds. Local timing hid it because `node:sqlite` is in-process, so I
measured query COUNT instead of wall-clock time. I also checked the schema and found no index on
`notes.lead_id` (nor on `leads.team` / `leads.created_at`), so each per-lead count would also scan
the notes table.

**Cause.** A per-row query pattern (N+1) against a database where every query is a network round trip.

**Fix.** (a) Replace the loop with a single query: `LEFT JOIN users` for the owner name and a
correlated `COUNT(notes.id)` subquery for the note count — round trips drop from `2N + 1` to a small
constant. The JSON shape is unchanged, so the front end needs no edits. (b) Add
`server/migrations/006_indexes.sql` covering `notes(lead_id)`, `leads(team)` and `leads(created_at)`
so the count and the list/digest/date-range scans are index lookups rather than table scans.

**Test.** `test/query-count.test.js` — wraps the DB in a Proxy that counts `prepare` calls, lists 50
leads, and asserts the count is a small constant. Fails before (~102), passes after (<= 6). The index
in (b) is a supporting measure and is not separately asserted by that test.

---

## INC-4 — A sales manager can see Accounts leads

**Report.** "A sales manager says she can see leads that belong to the Accounts team."

**How I found it.** `leadScope` returned `1 = 1` for both admin and manager, even though its own
comment and the README say a manager sees only their team. While checking this I also noticed the
by-id routes (`GET /api/leads/:id`, `POST /api/leads/:id/notes`) never applied `leadScope` at all, so
any signed-in user could open or annotate any lead by guessing its id (an IDOR).

**Cause.** (a) Manager treated as unrestricted. (b) Object-level authorization applied only to the
list route, not the detail/notes routes.

**Fix.** `server/lib/access.js` scopes managers to `leads.team = ?`. A small scope-aware lookup helper
(`findVisibleLeads`) applies `leadScope` to a single id and is used by both by-id routes, returning 404
when the lead is out of scope.

**Test.** `test/access.test.js` — (a) a sales manager listing leads receives only sales teams;
(b) a sales member requesting an accounts lead (detail and notes) gets 404. Fails before, passes after.

---

## INC-5 — Notes show up empty after the latest migration

**Report.** "After the latest database migration, the notes on every lead show up empty."

**How I found it.** Migration `003` added `content` then ran
`UPDATE notes SET content = body WHERE content IS NOT NULL`. Right after `ADD COLUMN`, every existing
row has `content = NULL`, so the predicate is never true and nothing is copied. The detail route reads
`notes.content AS text`, and the seed inserted only `body`, so every pre-existing/seeded note rendered
blank. Verified with `SELECT id, body, content FROM notes LIMIT 5;` — `body` populated, `content` NULL.

**Cause.** An inverted predicate in the backfill (`IS NOT NULL` should be `IS NULL`).

**Fix.** `003` has already run in production and must not be edited, so add
`server/migrations/004_backfill_notes_content.sql` that backfills `content` from `body` where it is
still NULL. `server/seed.js` now writes both `body` and `content` so fresh databases render notes too.

**Test.** `test/migrations.test.js` — builds a database where `001/002/003` have already been applied,
inserts a note with `body` only, asserts `content` is NULL (the production state), applies pending
migrations, and asserts `content` now equals `body`. Fails before (no repairing migration), passes after.

---

## INC-6 — Duplicate thank-you emails and duplicate leads

**Report.** "Some people get our thank-you message twice, and their lead shows up twice."

**How I found it.** The form sends a stable `submission_id`, but the API only stored it — there was
no lookup and no uniqueness constraint, so every tap produced a new row. The thank-you email was also
sent before the insert, so it was not tied to the write. `SELECT submission_id, COUNT(*) FROM leads
GROUP BY submission_id HAVING COUNT(*) > 1;` reproduced the duplicates.

**Cause.** No idempotency-key handling, no uniqueness constraint, and email sent before the lead was
persisted.

**Fix.** (a) A partial unique index on `submission_id` (NULLs still allowed) as the race-condition
backstop. (b) The route first returns an existing lead for a repeated `submission_id`, and on a unique
violation from a concurrent duplicate returns the winner instead of erroring. (c) The thank-you email
is sent only after a successful insert, so it can never outlive a failed write.

**Test.** `test/dedupe.test.js` — submits the same payload with the same `submission_id` twice
concurrently and asserts exactly one lead and one outbox email. Fails before (2 and 2), passes after.

**Deploy note.** The unique index will fail to build if production already contains duplicate
`submission_id` values. Clear them first (query above) before shipping `005`.

---

## Verification

    $env:TZ='UTC'
    node --test

| Test file | Proves |
|---|---|
| `test/digest.test.js` | INC-1 — the IST digest window includes the first hours of the IST day |
| `test/stats.test.js` | INC-2 — the day count is shared across instances |
| `test/query-count.test.js` | INC-3 — listing is a bounded number of queries, not per-row |
| `test/access.test.js` | INC-4 — manager team scoping and no cross-team by-id access |
| `test/migrations.test.js` | INC-5 — existing notes are repaired by a new migration |
| `test/dedupe.test.js` | INC-6 — a repeated submission is idempotent |

---

## Change summary

| Incident | Files |
|---|---|
| INC-1 | `server/lib/digest.js` |
| INC-2 | `server/app.js` |
| INC-3 | `server/app.js`, `server/migrations/006_indexes.sql` (new) |
| INC-4 | `server/lib/access.js`, `server/app.js` |
| INC-5 | `server/migrations/004_backfill_notes_content.sql` (new), `server/seed.js` |
| INC-6 | `server/migrations/005_submission_id_unique.sql` (new), `server/app.js` |

New tests: `digest`, `stats`, `query-count`, `access`, `migrations`, `dedupe` — plus a shared
`listen()` helper in `test/helpers.js`.

Each change is local to the reported behaviour; no route signatures, response shapes or UI contracts
were changed, and no already-applied migration (001–003) was edited. The three new migrations are
additive and run in filename order.

## Known follow-ups

- Commit the new migrations (`004`, `005`, `006`) so they reach production.
- Confirm production has no duplicate `submission_id` values before applying `005`.
- Remove the dead commented block in `server/app.js` (the old `rows = leads.map(...)`).
- `package-lock.json` has unrelated platform-metadata churn; restore it to keep the diff clean.