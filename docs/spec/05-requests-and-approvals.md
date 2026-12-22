# 05 Requests for input and approvals ("Needs you")

Agents ask the owner for decisions, approvals and input through a dedicated tool. The owner sees one inbox and answers with one tap.

## 1. Request
Fields: id, agent, kind (decision | approval | input | status/fyi), state (open | snoozed | answered | dismissed | expired | fyi), urgency (low | normal | high),
title (max 120), body (max 4000), options (2 to 6 labelled choices; ids by position), action (approvals: the exact action text, max 500), optional reference to a task or
conversation of that agent, source (v1: agent only; later: schedule, ci), created time, expiry (open approvals: 24 hours), answer, taint flag. The server sets agent, source, taint, created, state, expiry, id; a
request body naming any of them is rejected. A request's text never changes after creation.

## 2. Agent side
- **Ask:** decision (needs 2 to 6 options, each at most 40 characters, unique), input (free text, options optional), approval (action required; options fixed to approve/deny; agent cannot supply them).
- **Check:** an agent reads the state and answer of its own requests only.
- **Status:** a fyi item that never needs an answer and never counts as open (max one per minute; last 20 kept).
- Limits: 10 open requests per agent, 20 asks per hour. Over a limit: 429. Unknown keys: 400. Agents at any autonomy level may ask. Asking never blocks the agent.
- Taint never blocks asking; the request is stored as tainted and shown as "made while handling a member's message".
- An agent can never answer, snooze, dismiss or approve a request.

## 3. Owner side
- Owner session with 2FA only. List by state (open sorted by urgency then age, snoozed, history up to 200, fyi, all), filter by agent, count of open (snoozed and fyi excluded).
- **Answer:** choose an option or type free text (max 2000), exactly one; approvals accept a choice only; a second answer is refused (409); a snoozed request can be answered.
- **Snooze:** 5 minutes to 7 days; returns to open with its urgency. **Dismiss:** any state including fyi.
- A chat message never answers a request.
- The answer is delivered as one message into the request's conversation (else the owner's DM with the agent), from the owner, with a tag built by the server naming the request id and the chosen option (approved or denied, or the option's 1-based number, #645), never the agent's title or labels (G1 ruling, 2026-12-05); free text goes in raw. If the request was tainted, the answer message is tainted too. Dismiss and expiry post a one-line system notice to the agent.

## 4. Approvals for hard stops
**The hard-stop list (single source, referenced from 06):** spending money; deleting data, repositories or accounts; changes to access, permissions, billing or secrets; messages to people outside the team; and, for supervised agents, any action outside their own repositories.
- Approve creates a **grant** bound to the request id, the agent and the hash of the exact action text. Single use, expires 24 hours after being granted. An open approval expires 24 hours after creation and cannot then be answered.
- The agent redeems the grant, giving the exact action text. The platform checks: own request, approved, unused, unexpired, hash equal (byte-exact), then marks it used atomically (two concurrent redemptions cannot both succeed). Any other result: refused with a reason.
- Nothing is ever auto-approved: no default option, no timeout approval, no agent-side approval. A tainted approval can only be approved by the owner tapping it and shows a warning.
- Where the platform checks it: held tasks (an approval referencing a held task of the same agent clears the hold once); a single redemption check any server gate may call. Actions the platform cannot see (spending, outside messages, access) still depend on the agent's instructions to ask and wait; the platform records the grant.

## 5. Delivery to the owner
- Owner views: counts of open requests on the state summary and per agent; live push events on every change (create, answer, snooze, wake, dismiss, expire). Members never see requests.
- Mobile and web show the inbox as cards; text is plain (never rendered as markup).

## 5b. Vault requests (D122)
A request an agent makes with `vault_request` (07, 2.3) is a Needs you item with a server-written title ("Add a password for <host> for <agent>"). It differs from other requests in two ways: it cannot be answered by hand (an answer is refused), and its action opens Passwords with the add form prefilled and the agent's grant pre-selected, saved only when the owner confirms. It is answered by saving an entry for exactly that origin with the agent granted, and it never carries a password. It is refused on a tainted turn.

## 6. Audit
Events for ask, answer, snooze, dismiss, expire, approval used, and denied attempts. Details hold ids, kind and agent, never title or body.

## 7. Acceptance
- An agent cannot approve its own request or read another agent's.
- An approval cannot be reused or applied to different action text.
- Expiry works even if the timer is late (checked on read too).
