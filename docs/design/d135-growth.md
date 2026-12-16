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
One table, `activity_days(day TEXT, instance_id TEXT, via TEXT, PRIMARY KEY(day, instance_id, via))`, `day` = UTC date, `via` = `poll` | `tunnel`. A row means "this instance was seen that day". It holds an opaque instance id (already public-key-derived, no name, email or IP) and a date, nothing else. In memory the cloud keeps a Set per day and flushes it on change (at most one insert per instance per day per via), so a poll costs a Set lookup.

Retention: rows older than 400 days are deleted by the daily sweep (retention by week of first link needs the first-seen week, which `instances.created` already gives). Revoked instances' rows are deleted with the revoke. A name release does not matter (rows are by instance id).

Aggregates (computed on request from the two tables, cached 5 minutes; no stored aggregate carries an id): new per day/week, cumulative linked (minus revoked), active per day/week/month (distinct instance ids in `activity_days` over the window; `poll` or `tunnel`), weekly retention (of instances first linked in week W, the share active in W+1 ... W+12). Small cells: any count under 5 is shown as "<5" so a single instance can't be singled out by a filter.

## Relay report
The relay already signs its lookups to the cloud (`orcie-relay-iat` / `orcie-relay-signature`). Add `POST /api/v1/relay/seen` signed the same way, body `{day, ids:[...]}` at most 1000 ids, sent at most once a minute with the ids newly connected since the last report. The cloud inserts `via='tunnel'`. Refused unless the relay signature checks; the body is bounded; unknown ids are ignored (no row for an id that isn't an instance).

## The /admin route (cloud)
`GET /admin` (HTML, no JS needed, one page) and `GET /admin/data.json`. Guarded by a Google sign-in reusing `google.ts`: the cloud has no admin identity today, so a new setting `ORCIE_CLOUD_ADMIN_SUB` (the owner's Google `sub`, not the email, so an address change or reuse doesn't hand it over) is required; unset means the route does not exist (404). Session: its own `__Host-` cookie, HttpOnly, SameSite=Strict, 30 minutes, signed by a key from the existing seal store; CSRF not needed (read only, GET). Everything else, including any other Google account, gets 404 not 403 (no hint that a page exists). Rate limited per address. Every view is logged as a counter only (no address). Responses carry `cache-control: no-store`, `x-robots-tag: noindex`, and `/admin` is not in the sitemap or robots allow list.

## Privacy page stays true
`site/privacy.html` ("The Orcie cloud ... the cloud keeps:") lists the registration (random instance id, public key, approver's Google account id, time, revoked) and the claimed name. It does not list activity. The same PR adds one line: the cloud keeps, per Mac, the days it was seen online (a date and the random ID, nothing else), to count active installs, and deletes them after 400 days. The "last updated" date changes; the wording needs the owner's approval. Still no name, email, IP, message or agent content. Tests: a page-text assertion on the new line, and a table-schema test that fails if `activity_days` gains any column.

## Open question for the owner
Version and OS mix cannot be built from "data the cloud already has". Adding it means Orcie sends a version string (and OS) in the signed mailbox call, one more field per instance, plus a privacy-page line. Recommended: ask for a yes/no; if yes, a separate slice storing the latest `version, os` per instance (not per day) and aggregating it with the same small-cell rule.

## Slices
1. `activity_days`, the in-memory flush, mailbox hook (cloud only), sweep, tests.
2. Relay report (relay + cloud route), tests with a forged and an unsigned report.
3. Aggregates, `/admin` auth and page, privacy text, tests (not-admin 404, wrong `sub`, expired cookie, small cell masking, no id in `data.json`).
4. (If the owner says yes) version and OS.

## Tests and mutations
Rollup idempotent (a thousand polls give one row); revoke deletes rows; sweep at 400 days; aggregates against a seeded set (week boundaries in UTC); retention table; unsigned or wrongly signed relay report writes nothing; admin: unset setting 404, other Google account 404, no cookie 404, `data.json` has no id or name or address; `Cache-Control` and `noindex`. Mutations: drop the small-cell mask, drop the sub check (compare email instead), store the address, skip the signature check.
