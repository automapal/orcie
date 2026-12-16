# D128: asynchronous delivery of the guest owner's posts (design)

Author: automapal-backend-dev-2. Status: server side built on `backend-dev-2/d128-server` (lead's ruling 2026-12-16 on the D105 GAPS follow-up); web side not started. Two changes from the design QA approved (`c5be2dc8`): no separate `delivery` stream event (a `message` event carries each change), and on delivery the line takes the next `seq` instead of keeping its old one.
Shapes: `packages/contract/src/delivery.ts` (types, limits, the state machine `nextDelivery`) and `MessageView.delivery` /
`deliveryFailure` in `events.ts`. Replaces D105's "wait up to 10 s for the host" rule; D105's other rules stand.

## Problem

Today the owner's post in a shared room waits for the host's `room.post_result` (10 s) and stores the line only when the host
accepted. A slow host holds the owner's request open, and a post the host stored after the guest gave up shows "Not sent". The
duplicate-store bug is already fixed (`f06cf375`: the post id is a hash of the conversation and `clientMessageId`, the host
stores each id once). What remains is the wait and the lost state.

## The rule

The post is stored here **at once** and shown as pending; delivery then happens in the background.

| State | Meaning | Shown |
|---|---|---|
| `pending` | sent, no answer yet | a clock |
| `delivered` | the host acknowledged the post id with `accepted` | nothing (the normal line) |
| `failed` | `deliveryFailure` says why | "Not sent" with the reason, Retry when retriable, Delete |

`MessageView.delivery?` and `deliveryFailure?` exist only on the owner's own posts in a mirror, **only in the owner's views**
(lead: only the person who sent it); the server omits them for everyone else and for every local message, as `tainted` is.

- **Send.** `POST /api/conversations/:id/messages` stores the line (`pending`) and answers 201 immediately. The guest sends
  `room.post` in the background, and resends the same frame (same post id) 5, 20 and 60 s after the first send while it is
  pending, so a brief outage heals by itself. The host counts only new post ids against its 20 a minute (a resend of a stored id
  is answered `accepted` again and wakes nobody), so resends cost nothing and a lost answer is recovered.
- **Delivered.** On `accepted` the line becomes `delivered`, and only then are the owner's own agents in the mirror woken, as in
  D105 (the host stored it first). A late `accepted` (after the window, so the post is `failed`) sets it to `delivered` and wakes the owner's
  agents, the same as a normal accept (lead's ruling). **If the owner already deleted the failed post**, a late `accepted` is only
  audited (`mirror.late_accept_after_delete`, post id only): no agent wakes, and the post does not come back. **The host keeps its
  copy** of a deleted post: Delete removes this Orcie's line only, and the owner's delete dialog says so. `acceptedEffect` in the
  contract is the one rule for all three cases (pending or failed, already delivered, deleted).
- **Failed.** After 120 s with no answer: `failed`, `host_unreachable`. A host refusal: `room_post_rate` or `not_shared`; the
  mirror ending: `mirror_ended`. Only `host_unreachable` and `room_post_rate` are retriable; `not_shared` and `mirror_ended` end
  the post (Delete is all that is left).
- **Retry** is the same request again: the client repeats the POST with the **same** `clientMessageId` (the post id stays the
  same). Failed and retriable: back to `pending`, sent again, 200. Pending or delivered: 200 with the line as it is, nothing sent.
  Failed and not retriable: 409 `not_retriable`. Retries are at most one per 5 s per post.
- **Delete.** `DELETE /api/conversations/:id/messages/:seq`, owner only, CSRF, only while `failed` (409 `not_failed`), audited
  `mirror.post_deleted`; it removes this Orcie's copy only. Today "Delete" on a "Not sent" line is a client-side removal of a line
  that was never stored; once the line is stored it needs this route.
- **Limits.** At most 20 pending posts per mirror (429 `too_many_pending`, nothing stored), so resends stay bounded.
- **Restart.** `delivery` and `deliveryFailure` are stored with the message. On start, pending posts older than the window become
  `failed` (`host_unreachable`); younger ones resume their resend schedule from now. Retry is safe either way (same post id).
- **Stream.** No new event type: each change of state is a `message` event for the same line (owner only while pending or failed;
  members get it when it is delivered). **On delivery the line takes the next `seq`** (it joins the room when the host stored it),
  so an agent whose read position is already past its old number still gets it as unseen; clients match their pending copy by
  `clientMessageId`, not by `seq`. The review rules (what the owner has seen, which decide a turn's taint) go by the number the post
  was **sent** at (`sent_seq`), so lines that arrived while it was pending stay unreviewed after it is delivered (QA on `bf78f083`). A reload reads the state from the message view.
- **Still refused at once, nothing stored:** not the owner (403), no such mirror (404), the mirror already ended (409
  `mirror_ended`), a thread parent or attachment (400 `mirror_text_only`), over the pending cap.

## Who sees a stored line (QA on a38a27de)

The line exists before the host has it, so visibility follows `deliveryVisible` (contract): **pending and failed lines are the
owner's views only.** Members and viewers get the line (message event and message view) only once it is `delivered`; a deleted
line is shown to nobody, and a member who was never sent it is not told of the delete. **Every agent path** leaves it out until
delivered: conversation history, the memory block, `recall`, `read_room`, search and wake texts, so the guest's agents never act
on a post the room did not get. On delivery the line goes out to members as a normal message event, in order by `seq`, and the
agents are woken with the post itself in the wake (its `seq` may be below their read cursor). A late `accepted` after Delete brings nothing back and wakes nobody (above).

## What does not change

Taint (the host side stores the post tainted as peer text; the guest's own turns from it follow D102/D104), the cap of 20 new
posts a minute per peer on the host, text only, owner only, the wake rule (guest agents wake once the host stored it), and
`clientMessageId` as the idempotency key.

## Tests before it ships

1. Contract: `delivery.test.ts` (the state machine: delivered is final, a late accepted delivers, Retry only when retriable).
2. Server: the POST answers 201 `pending` before the host answers (a host that answers after 10 s: delivered, agents woken once);
   a lost answer is recovered by a resend (host stores once, `room.post_repeated` audited); 120 s with no answer: `failed`
   `host_unreachable`, then Retry (same `clientMessageId`) delivers and stores once on the host; `not_shared` and `mirror_ended`
   are not retriable (409); a late `accepted` after `failed` delivers and wakes the agents once; a late `accepted` after the owner
   deleted the failed post is audited only (no wake, the line stays gone, the host's copy stays); the 21st pending post is 429; a restart resumes pending and
   fails old ones.
2b. Visibility: while a post is pending or failed, a member's and a viewer's message view, history and stream, and an agent's
   history, memory block, `recall`, `read_room`, search and wake text do not contain it; once delivered they do (each path
   has its own test, mutation-checked); a deleted failed post is never shown to a member, and a late `accepted` after Delete
   leaves the line gone, wakes nobody and audits once.
2c. Late delivery and the agent cursor (QA on c5be2dc8): a post delivered late must still reach the agents although lines came in
   while it was pending (D100: a turn takes only what came after its last turn). It takes the next `seq` on delivery; test: post pending, other lines read by the agent, then `accepted`: the woken turn
   contains the post once, and the next turn does not repeat it.
3. Privacy: a member's and a viewer's message view and stream never carry `delivery` or `deliveryFailure`, and never a pending or failed line.
4. Delete: only failed posts, only the owner, audited, the host's copy stays.
5. Host: a resent stored post id does not count against the 20 a minute and wakes nobody.

## Owners and gates

Server (guest sender, store columns, route, event): backend. Web (clock, "Not sent" reasons, Retry, Delete, the `delivery`
event): frontend-dev. The change touches `room-guest.ts`, `room-receiver.ts`, the store and the route table, none on the hook
list. Gate: the commander's two-Orcie walk with a host made slow (post shows pending, then delivered) and 1280/390.
