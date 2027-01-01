# D1660: session lifecycle (core-owned sessions, policy, restarts, re-check, devices, errors)

Status: proposed. Issue #1660 (related #1632, #1633, #1440). Design only; no code lands with this note. [automapal-orcie-be-4]

<!-- hr-capability: Stay signed in through network drops and restarts, see your signed-in devices and sign out of one you don't use, and set how long sessions last for each sign-in method; Settings → Security → Signed-in devices (everyone) and Settings → Sign-in methods → Sessions (owners) -->

The problem: pilot users are signed out after short network drops and after restarts. The rule this note keeps everywhere:
**a person is signed out only when their session is really over (expired, revoked, deactivated, or the identity source says
no). A network error, a restart or a plugin that is down never signs anyone out.**

## 0. Where we are today

- Web sessions already live in SQLite (`adapters/sqlite-web-sessions.ts`, table `web_sessions` in orcie.db): `workspace_id`,
  `key_hash` (sha256 of the cookie token, never the token), `csrf`, `created`, `last`, `passed` (second factor), `person_id`,
  `public_id`, `host` (listener / Host the session is bound to), `device` (e.g. "Chrome on Android"), `device_new`. A
  restart of the server process therefore already keeps core sessions. `purge(now, idleMs, maxMs)` runs at startup.
- `web_person_devices(person_id, id_hash, first_seen)` backs the D94 device cookie (`orcie_dev`); it never holds an IP.
- Limits are global, not per workspace or source: `DEFAULT_SESSION_IDLE_MS` 14 d and `DEFAULT_SESSION_MAX_MS` 30 d, set only
  by server options (`sessionIdleMs`, `sessionMaxMs`); nothing in Settings. LAN plain http clamps to 20 min idle / 2 h max
  (`LAN_SESSION_IDLE_MS`, `LAN_SESSION_MAX_MS`); LAN TLS uses a sliding 30 d window (`LAN_TLS_REMEMBER_MS`).
- Renewal is server-side: `touch` at most every `min(60 s, idle/100)`. The cookie `Max-Age` is the absolute maximum and is not
  re-sent on touch (except LAN TLS).
- `sessionOf(req)`: hash the cookie → `get` → host binding → idle / absolute check (expired rows are deleted) → person exists
  and is not disabled (else the row is deleted) → `touch` + `people.seen`. There is no re-check of identity or permissions
  beyond that, and nothing asks a plugin.
- `cutStreams(keys)` ends SSE streams and closes live-view WebSockets (close 1008). It already runs on disable, person
  removal, password change / reset, second-factor reset and `POST /api/sessions/:id/revoke`.
- `GET /api/sessions` (owner; a co-owner sees only their own) returns `{id, personId, createdAt, lastUsedAt, current,
  secondFactorPassed}`: no browser, no IP, no source. Members have no device list.
- Plugin sign-in: `plugin-routes.ts` `signedIn` still answers `not_available` (slice 3 of #1632), so a plugin sign-in does not
  yet create a core session. The pilot's plugin keeps its own cookie today; when the plugin process restarts or loses its
  state, that sign-in is gone. This is the most likely cause of "signed out after a restart".
- Web client (`apps/web/src/api.ts`): every 401 calls `onSignedOut()` and throws `SignedOutError`; `App.tsx` `goSignedOut`
  then freezes the outbox and shows the sign-in page. 403 already shows `forbiddenText`. Network errors and 5xx are not
  classified, and while the server restarts some paths end up in the signed-out state. `GET /api/session` answers 401 with
  no body for expired, revoked and unknown alike.

Likely causes of the pilot reports, to confirm in slice 0 (§8): (a) plugin cookies outside core; (b) the LAN plain-http
20 min idle clamp; (c) the web treating restart-time failures as sign-outs.

## 1. Core owns every session

- Every sign-in method ends in the same core call: Google, password, LAN, the automapal handoff, and plugin sources
  (`signedIn` in plugin-routes, landing with #1632 slice 3). That call is today's `addSession` path: it writes the
  `web_sessions` row, sets the one core cookie (`sidOf(req)` names: `sid` / `__Host-sid` / LAN names) and audits.
- **Plugins never set cookies.** The plugin host strips `Set-Cookie` from any plugin response that passes through core
  (`hook.request` and the sign-in callback), and audits `plugin.cookie_dropped <id>` once per plugin per boot. A plugin that
  needs per-person state keys it on the `personRef` core already gives it. The strip ships in §8 slice 5, with or after
  #1632 slice 3; until then plugin sign-in still relies on the plugin's own cookie.
- New column `source TEXT NOT NULL DEFAULT 'legacy'` on `web_sessions`: `google`, `password`, `lan`, `automapal`, or
  `<pluginId>--<signinId>` (the d1632 §1 source id). Existing rows read as `legacy` and use the workspace policy.
- New column `sub TEXT` (nullable): the provider subject at sign-in, used by the re-check (§3). Not shown in any API.

## 2. Policy: per workspace, with a per-source override

Table `session_policy(workspace_id, source, idle_ms, max_ms, renew, recheck_ms, grace_ms, geo)`; `source = '*'` is the
workspace row, any other value is an override for that source id. Lookup: the override row if present, else the workspace
row, else the built-in defaults. Each field falls back on its own (a null in an override row means "use the workspace row").

| field | meaning | default (today's behaviour) | allowed range | rows |
|---|---|---|---|---|
| `idle_ms` | sign in again after this long without a request | 14 d | 5 min … 90 d | workspace, override |
| `max_ms` | sign in again this long after sign-in, whatever the activity | 30 d | ≥ `idle_ms`, ≤ 365 d | workspace, override |
| `renew` | activity moves the idle window | on | on / off (off: idle is measured from sign-in) | workspace, override |
| `recheck_ms` | how long a session goes before the identity re-check (§3) | 15 min (new) | 1 min … 24 h | workspace, override |
| `grace_ms` | how long a failing plugin re-check keeps the notice up before open choice 2 applies (§3) | 1 h (new) | 0 … 7 d | workspace, override (plugin sources only) |
| `geo` | network label in the device list (§4) | `off` | `off` / `local` | workspace only; refused 400 on an override |

- The pilot's example (idle 7 d, max 30 d) is one workspace row or one override for their plugin source.
- Routes: `GET /api/settings/sessions` and `PUT /api/settings/sessions` (body `{workspace: {idleMs, maxMs, renew,
  recheckMs, graceMs, geo}, overrides: [{source, idleMs?, maxMs?, renew?, recheckMs?, graceMs?}]}`; an omitted override
  field falls back to the workspace row), gated by `settings.signin`. Out-of-range values, `geo` on an override and
  `graceMs` on a non-plugin source are refused 400 `policy_invalid` with the field name. Each change is audited
  `session.policy <source> idle=… max=… renew=… recheck=… grace=… geo=…` (only the fields the row carries).
- A change applies to existing sessions at their next request: `sessionOf` reads the policy for the row's `source` (cached
  per workspace, invalidated on PUT). Shortening a limit can end sessions at their next request; this is shown as a warning
  next to the save button, not a confirm dialog.
- The LAN clamps stay as a ceiling for **plain http LAN only** (they guard a cookie sent in clear); the UI shows the
  effective value. Whether to lift 20 min to a larger plain-http ceiling is open choice 1.
- Cookie lifetime follows the policy: `Max-Age = created + max_ms - now`. When `renew` is on and a touch happens, the cookie is
  re-sent with the remaining `Max-Age` so browsers that cap cookie life still keep it. `purge` at startup uses each row's
  policy, not the global constants.

## 3. Restarts and the identity re-check

Sessions already survive a server restart (§0). What is added is a re-check, so that surviving does not mean trusting stale
facts.

- New column `checked_at INTEGER` on `web_sessions` (null for old rows). New in-memory value `bootAt`.
- `sessionOf` re-checks when `checked_at < bootAt` (first request after a restart) or `now - checked_at > recheck_ms`
  (default 15 min, a field of the workspace policy row, range 1 min … 24 h). Between re-checks the request path is as today.
- **Core re-check (every source):** the person still exists, is not disabled or pending, and the role / permission keys are
  re-read (#1633). The session row does not cache permissions; the re-check only ends the session when the person is gone or
  disabled. A role change never signs anyone out; it changes what the next 403 says.
- **Plugin re-check (plugin sources only):** core calls a new contract method:

  ```ts
  // packages/contract/src/plugins.ts, host → plugin
  "signin.check": [
    { id: string; personRef: string; sub: string },
    { valid: true } | { valid: false; reason?: "unknown" | "disabled" | "revoked" }
  ];
  ```

  `PLUGIN_API_VERSION` goes from 1.0.0 to 1.1.0 and `@orcie/plugin-sdk` gets the matching handler type plus a default
  that answers `{valid: true}`. Core calls `signin.check` only when the plugin's `initialize` reported api ≥ 1.1. A plugin on
  the 1.0 SDK is never asked: the core re-check alone applies, and the source shows "re-check not supported" in Settings →
  Sign-in.
- Outcomes:

  | plugin answer | what happens |
  |---|---|
  | `{valid: true}` | `checked_at = now`; the request goes on |
  | `{valid: false}` | the session row is deleted, `cutStreams`, audit `session.ended <publicId> plugin_check <reason>`; the request gets 401 `signed_out` |
  | timeout (3 s), plugin stopped, crashed or any transport error | **grace**: the request goes on, `checked_at` is not moved, the response carries header `Orcie-Signin-Unavailable: <source>` and the web shows the "sign-in service unavailable" notice |

- Grace period: `grace_ms`, default 1 h, range 0 … 7 d, policy field (per source). It starts at the first failed check
  (`check_failed_at` column). While inside it, core retries the check at most once per minute. After it, core still does not
  sign the person out; calls that need a fresh check (none in v1) would answer 503 `signin_unavailable`. Whether the end of
  the grace should sign out is open choice 2; the default here keeps the issue's rule "never sign out on a plugin error".
- A restart of the plugin alone is the same as a timeout: grace, never a sign-out.

## 4. Devices and sessions (Settings → Security)

Each person sees their own sessions; the list is what the issue calls the device list.

- New columns on `web_sessions`: `last_ip TEXT` (written on touch when it changed) and `first_ip TEXT`. IPv4 is stored as is;
  IPv6 is stored as is and shown as its /64. The IP is today's `clientAddress(req)` in server.ts: the forwarded header only
  on the tailnet listener, the relay's client address on the public listener, else the socket address.
- **Shown: browser (`device`), source label, signed-in time, last active time, and the IP or network.** Pm's default is no
  geo lookup at all. The owner may turn on a coarse local guess (`session_policy` workspace field `geo: "off" | "local"`):
  "local" only labels private ranges ("this network", "LAN", "VPN / tailnet" from the CGNAT range) from rules in core. There
  is no geo-IP database and no external lookup in either mode, and **IPs never leave the server**: they are not sent to
  plugins, the relay, telemetry or logs shipped anywhere; audit rows store the `publicId`, not the IP.
- Routes (access `session`, own sessions only):
  - `GET /api/me/sessions` → `[{id: publicId, device, source, sourceLabel, createdAt, lastUsedAt, ip, network, current}]`
  - `DELETE /api/me/sessions/:id` → deletes that one row, `cutStreams([key])`, audit `session.revoked self`; other sessions
    are untouched. Deleting the current one clears the cookie (as `POST /api/sessions/:id/revoke` does).
  - `POST /api/me/sessions/signout-others` → today's `deleteOthers`, plus `cutStreams`.
- The owner's `GET /api/sessions` gains the same fields; it stays owner only.
- Retention: `last_ip` / `first_ip` go with the row (deleted on expiry, revoke, purge). Nothing keeps an IP history.

## 5. Force sign-out and deactivation (within 5 s, including WebSockets)

- `POST /api/people/:id/signout`: ends every session of that person. Who may: the owner, and roles holding the permission
  key `people.signout` (new, #1633; see open choice 3 for the ceiling). An owner cannot be signed out by a non-owner.
  Audit `person.signed_out <personId> by <actor>`.
- Deactivation (PATCH person state → disabled) and removal already call `deletePerson` + `cutStreams`; they stay, and get
  the 5 s test below.
- **Every long-lived connection registers by session key.** Today `cutStreams` covers SSE (`streamsByKey`) and live-view
  WebSockets (`liveViews`). Each WebSocket upgrade that passes `sessionOf` (live view, terminal, any later one) must add
  itself to one `connsByKey` map, and `cutStreams` walks that map. A lint-style test lists the upgrade handlers in server.ts
  and fails when one does not register.
- Ending is synchronous with the request: the HTTP answer to sign-out is sent after the rows are deleted and the
  connections closed (close code 1008, reason `signed_out`). The 5 s bound is for other server processes and the web: the
  web's 5 s session poll (App.tsx) sees 401 `signed_out` and shows the sign-in page.
- A signed-out WebSocket client does not reconnect on 1008 with reason `signed_out`; on any other close it reconnects
  with back-off (§6).

## 6. The three errors

| case | server answer | web behaviour | en | zh-CN |
|---|---|---|---|---|
| signed out / expired | 401 `{code: "session_expired" \| "signed_out"}` | sign-in page (today's `goSignedOut`), the draft outbox is kept | "Your session has ended. Please sign in again." | "登录已过期，请重新登录。" |
| no permission | 403 `{code: "forbidden_perm", perm}` (exists) | stay signed in; show the 403 text in place | "You don't have permission to see this. Ask the workspace owner." | "你没有权限查看此内容，请联系工作区所有者。" |
| network or plugin problem | no answer / fetch error / 502 / 503 `{code: "signin_unavailable"}` / 504, or `Orcie-Signin-Unavailable` header | stay signed in; a banner "Connection problem, retrying…" or "Sign-in service unavailable, retrying…"; retry with back-off (1 s → 30 s) | "Can't reach the server. Retrying…" / "Sign-in service unavailable. You stay signed in; retrying…" | "无法连接服务器，正在重试…" / "登录服务暂不可用。你仍保持登录，正在重试…" |

- `contract/src/session.ts` gets `SessionEndedBody {code: "session_expired" | "signed_out"}`; 401 stays the status.
  `session_expired` = idle or absolute limit; `signed_out` = revoked, forced, deactivated or plugin said no.
- Web: one classifier in `api.ts` (`classify(res | error) → "signed_out" | "forbidden" | "retry"`). Only `signed_out` calls
  `onSignedOut()`. **A 5xx, a fetch error, a timeout or a 401 without a session-ended code during a restart never signs
  out**: a 401 without a body from an older server is re-checked once with `GET /api/session` after 2 s before it counts.
  If that re-check also answers a bare 401, the server is up and has no session for this cookie, so the web treats it as
  `session_expired` (sign-in page, outbox kept). A coded 401 counts at once; a 5xx, fetch error or timeout on the re-check
  is `retry`, not a sign-out, and the next failing request starts a new re-check.
  The D109 `bad_credentials` refusal stays as is. `goSignedOut` from `outbox.isFrozen()` is reviewed in the same slice so a
  frozen outbox after a network drop does not look like a sign-out.
- The strings are new i18n keys (`session.ended`, `session.forbidden`, `session.retry`, `session.signinUnavailable`) in en and
  zh-CN; the zh-CN wording above is a draft for the translator.

## 7. Tests (mapped to the acceptance criteria)

| criterion | test |
|---|---|
| idle 7 d / max 30 d with a mocked clock: activity on day 29 keeps it, day 31 asks to sign in, 8 idle days ask | vitest on the session store + `sessionOf` with an injected clock; policy as a workspace row and as a source override |
| a restart keeps a signed-in browser signed in | e2e: sign in, restart the server on the same data dir, reload, still signed in; and the same with a plugin source |
| plugin unreachable at re-check → stay signed in in the grace period, notice shown | vitest with a fake plugin that times out / is stopped; e2e checks the banner text; a 1.0 plugin is never called |
| force sign-out and deactivation end every session within 5 s, including WebSockets | vitest opens SSE + each WebSocket kind on two sessions, signs out, asserts all closed with 1008; the upgrade-handler registration test; e2e on the web poll |
| device list: browser, last active, IP or network, no external geo, IPs never leave; one device out leaves the others | vitest on `GET/DELETE /api/me/sessions`; a test that the plugin calls, audit rows and relay payloads contain no IP; no network call during listing |
| 3 errors have distinct en and zh-CN messages | web unit tests on `classify` (401 coded, 401 bare during restart, a second bare 401 on the re-check → signed out, 403, 502/503/504, fetch error) and an i18n test that the four keys exist and differ in both locales |

Each test is written red on main first, as usual.

## 8. Slices

0. Confirm the causes in §0 with the pilot's logs (no code): plugin cookie, LAN clamp, web on restart.
1. Web error classification + `SessionEndedBody` + i18n (§6). Fixes (c) on its own and is safe to ship first.
2. `source` / `sub` / IP columns, `session_policy` table, policy lookup in `sessionOf` and purge, Settings routes (§1, §2).
3. Device list routes and Settings → Security UI (§4).
4. Force sign-out route + `people.signout` key + `connsByKey` for every WebSocket, with the 5 s tests (§5).
5. `signin.check`, API 1.1.0, SDK bump, re-check and grace (§3), and the `Set-Cookie` strip with `plugin.cookie_dropped`
   (§1). Needs #1632 slice 3 (core-created plugin sessions) first: until then the pilot's plugin signs in with its own
   cookie, and stripping it would break plugin sign-in. Slice 5 ships with or after #1632 slice 3, never before.

## 9. Open choices

1. Plain-http LAN ceiling: keep 20 min idle / 2 h max, or allow the policy up to e.g. 7 d on LAN plain http? (Suggested:
   keep the clamp, show it, and point people to LAN TLS.)
2. End of the grace period: keep the person signed in with the notice (suggested, matches the issue), or sign out after
   `grace_ms`?
3. `people.signout` ceiling: v1 makes `people.*` owner only, and a role's ceiling equals its defaults. Either the admin role
   from #1633 gets it, or the key becomes the first key with a ceiling above the default for `member`.
4. Geo default: pm's default is "off" (IP or network only). The owner can switch to "local"; whether "local" is offered at all in
   v1 is the owner's call.
5. `recheck_ms` and `grace_ms` defaults (15 min / 1 h) are proposals.

[automapal-orcie-be-4]
