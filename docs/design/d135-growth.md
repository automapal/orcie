# D135: owner growth dashboard (design)

Author: automapal-backend-dev-2. Status: design for QA review before code. Private, owner-only, cloud side. Built only from what the cloud already has; no new data about people.

## What the cloud already has (read from the code)
| Signal | Where | Use |
|---|---|---|
| Link time | `instances.created` (registry.ts), `revoked` | New instances per day/week, cumulative, unlinks. Nothing new needed. |
| Name claim | `names` / `name_audit` (at, kind, instance_id) | Optional: instances that took a name. |
| Mailbox / invite polls | signed requests, so the cloud knows the **instance id** on each (server.ts `/api/v1/mailbox`, ~12 a minute per Orcie), but **nothing is stored** per poll | Daily activity: needs a rollup (below). |
| Relay connects | the relay (separate process) sees each tunnel HELLO with the instance id. The cloud only sees the relay's signed name *lookups*, which the relay caches, so they are not connects. | Needs a signed relay-to-cloud report (below). |
| Version, OS | **not sent today** (HELLO and mailbox carry neither) | Not available. See "Open question". |
| Addresses | per-address rate-limit buckets, in memory only | Never stored. |

## What gets stored: a daily rollup, no people
One table, `activity_days(day TEXT, instance_id TEXT, via TEXT, PRIMARY KEY(day, instance_id, via))`, `day` = UTC date, `via` = `poll` | `tunnel`. A row means "this instance was seen that day" (kept 35 days, see below). It holds an opaque instance id (already public-key-derived, no name, email or IP) and a date, nothing else. In memory the cloud keeps a Set per day and flushes it on change (at most one insert per instance per day per via), so a poll costs a Set lookup.

Retention of per-instance rows: **35 days** (enough for the 30-day active count), deleted by the nightly job; revoking an instance deletes its rows at once. After 35 days no table holds an instance id together with a day (QA: the rows are linkable to the approver's Google id through `instances`, so they are the shortest-lived thing here).

Nightly fold into id-free counts (one job, 00:10 UTC, idempotent by day):
- `active_counts(day PRIMARY KEY, d1, d7, d30)`: for yesterday, the distinct instances seen that day, in the trailing 7 days and in the trailing 30 days. Written once; a rerun for the same day changes nothing. This is what the active-per-day/week/month charts read, so history outlives the ids.
- `cohort_counts(link_week, week_offset, n, PRIMARY KEY(link_week, week_offset))`: for each **completed** UTC week W (folded once the week is over, while its rows still exist), for every instance first linked in week L (from `instances.created`), `n` = distinct such instances seen in W, at `week_offset = W - L`. Only completed weeks are folded, so a number is never half-counted, and a marker row (`fold_state`) records the last folded week so a missed night catches up within the 35 days.
- `new_counts` need no fold: `instances.created` is the existing data.
Cells under 5 are masked at read time as before.

Aggregates (computed on request from the two tables, cached 5 minutes; no stored aggregate carries an id): new per day/week, cumulative linked (minus revoked), active per day/week/month (distinct instance ids in `activity_days` over the window; `poll` or `tunnel`), weekly retention (of instances first linked in week W, the share active in W+1 ... W+12). Small cells: any count under 5 is shown as "<5" so a single instance can't be singled out by a filter.

## Relay report
The relay already signs its lookups to the cloud (`orcie-relay-iat` / `orcie-relay-signature`). Add `POST /api/v1/relay/seen` signed the same way, body `{day, ids:[...]}` at most 1000 ids, sent at most once a minute with the ids newly connected since the last report. The cloud inserts `via='tunnel'`. Refused unless the relay signature checks; the body is bounded; unknown ids are ignored (no row for an id that isn't an instance).

## The /admin route (cloud)
`GET /admin` (HTML, no JS needed, one page) and `GET /admin/data.json`. Guarded by a Google sign-in reusing `google.ts`: the cloud has no admin identity today, so a new setting `ORCIE_CLOUD_ADMIN_SUB` (the owner's Google `sub`, not the email, so an address change or reuse doesn't hand it over) is required; unset means the route does not exist (404). Session: its own `__Host-` cookie, HttpOnly, SameSite=Strict, 30 minutes, signed by a key from the existing seal store; CSRF not needed (read only, GET). Everything else, including any other Google account, gets 404 not 403 (no hint that a page exists). Rate limited per address. Every view is logged as a counter only (no address). Responses carry `cache-control: no-store`, `x-robots-tag: noindex`, and `/admin` is not in the sitemap or robots allow list.

## Privacy page stays true
`site/privacy.html` ("The Orcie cloud ... the cloud keeps:") lists the registration (random instance id, public key, approver's Google account id, time, revoked) and the claimed name. It does not list activity. The same PR adds one line: the cloud keeps, per Mac, the days it was seen online (a date and the random ID, nothing else), to count active installs, and deletes them after 35 days, keeping only counts. The "last updated" date changes; the wording needs the owner's approval. Still no name, email, IP, message or agent content. Tests: a page-text assertion on the new line (it says 35 days), and a table-schema test that fails if `activity_days` gains any column.

## Open question for the owner
Version and OS mix cannot be built from "data the cloud already has". Adding it means Orcie sends a version string (and OS) in the signed mailbox call, one more field per instance, plus a privacy-page line. Recommended: ask for a yes/no; if yes, a separate slice storing the latest `version, os` per instance (not per day) and aggregating it with the same small-cell rule.

## Gate
`activity_days` is new collection (the owner said only data the cloud already has), so nothing that writes it merges before the owner's explicit yes on the record and the 35-day wording (asked by the commander). Slice 3's read side for `instances.created` (new and cumulative) needs no such yes and can ship first.

## Slices
1. `activity_days`, the in-memory flush, mailbox hook (cloud only), 35-day sweep, nightly fold, tests. **Held for the owner's yes.**
2. Relay report (relay + cloud route), tests with a forged and an unsigned report.
3. Aggregates, `/admin` auth and page, privacy text, tests (not-admin 404, wrong `sub`, expired cookie, small cell masking, no id in `data.json`).
4. (If the owner says yes) version and OS.

## Tests and mutations
Rollup idempotent (a thousand polls give one row); revoke deletes rows; **no instance id older than 35 days in any table** (every table checked, after a fold and sweep at day 36); fold idempotent (run twice, same counts) and only for completed weeks; a missed night is caught up; aggregates against a seeded set (week boundaries in UTC); retention table; unsigned or wrongly signed relay report writes nothing; admin: unset setting 404, other Google account 404, no cookie 404, `data.json` has no id or name or address; `Cache-Control` and `noindex`. Mutations: sweep at 400 days, fold a partial week, drop the small-cell mask, drop the sub check (compare email instead), store the address, skip the signature check.

## Built (slice 3): how to turn it on
Set `ORCIE_CLOUD_ADMIN_SUB` to the owner's Google account id (the digits after `google:` in `instances.owner` for the owner's own Orcie; not an email). Unset, `/admin`, `/admin/signin` and `/admin/data.json` are 404. The owner opens `https://orcie.automapal.com/admin/signin` (a bare `/admin` is 404 without a session, so the page isn't advertised), signs in with Google through the existing `/auth/google/callback` (no new Google redirect address or credential), and gets a 30-minute `__Host-` cookie (HttpOnly, Secure, SameSite=Lax, HMAC over the expiry). Any other Google account gets the same 404. The page and `/admin/data.json` show counts only; 1 to 4 shows as `<5`.
