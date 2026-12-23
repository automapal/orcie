# 04 People, sign-in, roles, access, taint, audit

## 1. Identity and sign-in
- Sign-in with a Google account (authorization code + PKCE, state and nonce, verified email required, ID-token signature, issuer, audience, expiry all checked). Never take a redirect target from the request.
- The **owner** is the account whose verified email matches the configured owner email on first sign-in, then bound to that account's stable subject id. Nobody becomes owner if the owner email is unset.
- Everyone else starts **pending** (sees only their own profile). The owner approves, disables, or sets rights. States: pending, approved, disabled.
- Live streams are cut within 5 seconds of a session revoke or account disable (a hard bound used by tests).
- Sessions: random token in a secure, http-only cookie (hash stored, raw token only in the cookie). Up to 10 live sessions per person; the oldest end first. Disabling a person revokes sessions and cuts open live streams within a few seconds.
- A local-only owner sign-in link (command line) exists for first setup and recovery. It works only from the same machine, never through the public tunnel.
- Native app sign-in: same flow, but ends in a one-time code (60 s, bound to a verifier) the app exchanges for a session; the code is single use and burned on any attempt.
- Rate limits (v1 values): 10 sign-in starts per 5 minutes per client; 5 failed callbacks per 15 minutes per client and 5 per email; excess gets 429 with a retry-after value. Counters may be in memory (reset on restart); the client address is trusted from the tunnel only when explicitly enabled.

## 2. Owner two-factor (TOTP)
- 6-digit, 30-second codes, previous/current/next window; a used step cannot be reused.
- **Required** whenever the instance is public, when configured, and always once the owner enrolled; it cannot be switched off from the product (no disable route).
- Before the second factor: every route except the profile, 2FA routes and sign-out answers "2FA required" with no data; live streams are refused.
- Enrollment shows the secret once; confirming returns 10 one-time recovery codes once, rotates the session, signs out other sessions.
- Verify rotates the session. Lockout: 5 failures per account, 5 per session and 10 per client within 15 minutes; stored durably. Each scope locks independently: reaching the account limit locks verification for that account (including for a correct code), the session limit locks that session, the client limit locks that client address. A locked attempt gets the same generic 429 whichever scope tripped, so the response does not reveal which limit applied; it carries one uniform retry hint equal to the full lockout window (not the time remaining), which clients may show as "about N minutes" or ignore in favor of a fixed "try again later" message; clients never show a live countdown, because one would reveal the scope.
- The secret is encrypted at rest with a key held outside the database: a randomly generated key file created on first start (owner-only permissions, outside the data and repository folders), overridable by an environment variable; an OS keystore may be added later. The same file holds the server secret; recovery codes stored only as keyed hashes. Neither appears in logs.
- Lost phone: a local command on the machine resets 2FA (signs the owner out everywhere, audited).
- Several devices can be signed in at once; passing 2FA ends only the owner's other sessions that have not passed it.
- **D94: asked once, at sign-in.** The owner's code is asked only at sign-in (Google, then the code); members and viewers sign in with Google only. After sign-in no action asks again: there is no per-route second-factor gate and no re-auth. Instead every sensitive action (room granted, posting allowed, person approved, invite created, pairing approved, vault used, room made shareable, room shared with another Orcie) writes an audit row, and when it comes from a session made in the last 24 hours on a device that never signed in before (a random id in a long-lived HttpOnly cookie, known per person, never an IP address; the install's first device counts as known only when it signs in on 127.0.0.1; a headless install's first sign-in through the public address is new) it also raises the owner's Needs-you notice `access.unusual_device` (`GET /api/notices`); owner only, members and viewers get 404; dismissing an unknown or dismissed one is 404). Through the cloud, the owner is recognised or bound (also by `ORCIE_OWNER_EMAIL`) only from Google's own ID token checked on the instance, never from the cloud's assertion. Connect from a local owner session may re-bind an owner held by a pairwise `cloud:` sub to Google's sub, audited as `owner.rebound` with the old sub's kind only. A notice carries `action`, `device` (a User-Agent label, shown only, never decided on), `deviceId` (the acting session's id in `GET /api/sessions`, for "Sign out" on it), and `room` with `roomId` and `person` when named; room and person names are stripped of control and bidi characters and capped at 80.

## 3. Roles and grants
| Role | Reads | Posts | Never |
|---|---|---|---|
| owner | everything | yes | |
| contributor (member) | granted agents' rooms and granted rooms | text only, only if the owner granted "can send" | anything owner-only |
| viewer (read-only member) | granted rooms | no | everything owner-only |
- Grants are per room (access) and per agent (may address that agent). An agent grant alone gives nothing: a member sees only rooms explicitly granted, and a room the agent is added to later stays hidden until the owner grants it. Agent grants apply **in granted rooms only**; the owner's DM with an agent and agent-to-agent DMs are owner-only and look like they do not exist (404) to members.
- "Can send" is a per-person grant, default off; effective only if the server's member-sending switch is on, the person is not read-only, and the conversation is granted.
- The owner's own record cannot be edited. Role can never be set through the API. Unknown or non-existent ids and ungranted ids give the same 404.
- Owner-only (never reachable by a member, an agent, or the service token): secrets vault, resources, apps, restart, delete/lay-off, manage panel, live browser control, files outside granted conversations, access management, autonomy, budgets, tasks, requests, audit.

## 4. Request protection
- Host and Origin checks (rebinding and cross-site protection), a per-session anti-forgery token on every write from a browser, JSON-only bodies, strict content-type, no CORS headers ever, security headers (CSP, no-sniff, no-referrer, frame protection, HSTS on the public name only).
- The local service token (for the operator's CLI) is accepted only from a loopback socket with a local Host and no proxy headers.
- Unknown routes are owner-only (default deny). All owner writes require an owner session that passed sign-in (and the owner's code wherever it is required), plus the session's anti-forgery token (D94: pinned by a test over every write route).

## 5. Messages from members and taint (prompt-injection boundary)
- A member's message is stored with the real sender stamped by the platform. Body fields naming the sender, taint or extras are rejected (400). Members: text only, 1 to 8000 characters, 20 per minute and 200 per hour, counted durably.
- Display names are sanitized: look-alike characters are mapped for comparison; a name equal to the owner, an agent, a room, "user" or "system" gets " (member)"; mixed-script look-alikes are replaced.
- **Taint:** a message is tainted if a member wrote it, a connected agent wrote it (a third party controls its output), or an agent wrote it while working on something tainted (replies, sends, agent-to-agent). While an agent works on tainted input the platform refuses it: secrets access, hiring/edit tools, reminders and promises, browser help requests, file upload, memory remember/recall, room reading, approvals and any grant redemption. Every refusal is audited.
- **Scope of the work:** the platform-side taint decision (record of messages delivered into each turn), the refusal hooks on every agent-facing tool, the session rule and the audit are core server work; the agent runtime that runs turns must call them and carries no taint logic of its own.
- **Server-decided:** the platform decides taint from what it delivered into the turn; the agent cannot declare a turn clean (a forged or missing conversation hint changes nothing). A turn is tainted if its handled messages include a member's. Taint lasts for the rest of that conversation's session for that agent. When an owner message ends it, the platform starts a **fresh** session for that agent in that conversation (the earlier context, which holds the member text, is dropped), seeded with recent history in which member messages stay tagged and neutralized. Other conversations are unaffected.
- **Ends only by the owner:** a conversation stays tainted for an agent until an owner message newer than the latest tainted one has been handled by that agent. Acknowledgements, agent chatter, time and restarts change nothing.
- Host-session and external agents are conservative: refused while any of their conversations holds an unhandled member message.
- A member's request can create a **held** task or an owner request; it can never act with owner authority.
- Members have no agent-turn budget (D88, owner 2026-12-08: the per-person daily budget and the per-room limit are removed). What bounds a member: post limits (20 a minute, 200 an hour), each agent's own usage limit, the 12-message chain pause, and the owner turning the person off in People.

## 5b. Member threads and search (L2.4, GAPS row 59) [automapal-orcie-be-3]
Reading threads and searching already follow the conversation's own rule (01.6, 01.8). This section adds member replies in threads and fixes how far member search reaches.
- **Replying in a thread:** a member who may post in a conversation (3: can send, not read-only, conversation granted) may also send a reply with `parentSeq`. It is the same post: text only (attachments are still refused), 1 to 8000 characters, counted in the same 20 a minute and 200 an hour, sender stamped, tainted (5). A viewer cannot reply, the same as posting.
- **Parent:** the rules are the owner's (01.6): a reply to a reply attaches to the top-level message. A parent the member cannot see (for example a post still pending or failed in delivery) is refused exactly like one that does not exist (400 `bad_parent`), and nothing is stored, so a refusal never shows a message exists.
- **Agents:** a member's reply wakes agents by the thread rules (01.6: the thread's starter, earlier repliers and anyone @named), among the room's agents as for a top-level post (D88a); an agent grant is not needed. The agent sees the reply line (01.6) and its answer lands in the thread (01.6 reply routing). The turn is tainted and the existing refusals apply (5). An owner message ends the taint as before, whether posted in the thread or at the top level.
- **Unread and live:** a member's reply does not change the room's unread count or last message (01.6). The member's own replies never count as unread for them. Live reply events go only to people who can read the conversation.
- **Search:** a member or viewer searches exactly the conversations they can read now (granted rooms and their own member DMs, D116), thread replies included, with `parentSeq` so the thread opens. Results never carry `tainted`, work logs, the owner's DMs, agent-to-agent DMs or mirrors. A grant removed takes effect on the next search.
- **Search reach:** what a member cannot see is filtered out inside the query, not after it. A member's results and their `nextBefore` cursor are therefore not cut short by matches in conversations they cannot read. Today the 5000-row scan counts rows the member cannot see, so a member in a busy workspace can get an empty page with no cursor.
- **Tests (server):** a member's thread reply is stored, tainted, rate-limited with top-level posts and wakes the thread's agent (01.6 thread rules), whose answer lands in the thread. A viewer's reply gets 403 as a post does, an attachment on a reply gets 400, and a parent that is unknown, in another conversation or not visible to the member (pending or failed) gets 400 `bad_parent`; nothing is stored in any of these cases. Member search finds a granted thread reply with `parentSeq` and still finds a match behind more than 5000 newer matches in ungranted rooms, with paging. Revoking the grant empties that search at once.

## 6. Agent-facing prompt rules
- The platform writes a **roster** block per conversation (id, sanitized name, role per person), outside any message text.
- Agent instructions say: messages are tagged with their real author; only the owner can authorize spending, access changes, deletion, messages outside the team; a member's request is a request; never repeat the owner's private material to a member; when in doubt, ask the owner.

## 7. Making text safe for the prompt
- Normalize every kind of line break; prefix every continuation line of member and agent text with a marker; replace any line imitating a speaker tag (including indented ones or with zero-width characters); owner text and system notices stay raw; one-line renderings for recall and room reads use the same rules.

## 8. Audit log
- Append-only (updates and deletes blocked at the storage layer). Records logins, denials, service-token use, access changes, 2FA events, taint refusals, agent stop, request and approval events, autonomy/budget/pause, task events, send-grant changes. Actor comes from the session. No secrets and no message text. Rows an agent causes carry **on whose request** (the author of the message that started the turn; several authors or "mixed").
- Owner-only read access with a limit (1 to 500), newest first.

## 9. Acceptance (examples)
- A member message cannot make an agent read the vault; a forged "[user]" line inside a member message shows as a notice.
- Disabling a member closes their live stream within a few seconds.
- A forged conversation header on an agent call does not clear taint.
- A viewer cannot post; an ungranted conversation looks missing.
