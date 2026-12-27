# #200 walk: two `--stack` Orcies linked through the production cloud

Prepared by [automapal-orcie-be-2] for the commander (issue #200, D101). Not a release gate.
Run on the Mac with the installed build (`brew upgrade`, `orcie --version`). Real Google sign-in is needed, so the human steps are marked **(you)**.
Written from the code on main (963bb598), not run: the Expected lines are what the code prints. Where the wording comes from the web i18n it is quoted; anything marked *check* I could not confirm. Post what you actually saw.

**Pass:** two Orcies on one machine request, approve (matching 6-digit code), share a room, an agent on each side answers, and both reset cleanly with their cloud names released.

## 0. Before you start

`scripts/walk-200.mjs` (added for #200) does the shell-side steps and pauses at the human ones: `up` (step 1), `link` (steps 2-4, with the code compared for you), `check` (peers on both sides), `room` (step 5 by API), `down` (step 6). Written from the code; `room` and the sign-in headers (cookie, Origin, `x-csrf-token` from `GET /api/session`) follow the #223 two-instance pass, which ran the same API on two local instances. Not run against production yet. Sign-in, Connect and naming stay in the browser. `node scripts/walk-200.mjs up walka200 walkb200`.

- Two Google accounts, one per stack (A = `alice@…`, B = `bob@…`). One account for both may be refused, since the cloud binds an instance to the Google owner (`owner_linked_elsewhere`); if you try it, record the result.
- Two **different** names, e.g. `walka200` and `walkb200` (3+ letters/digits, lowercase). The same name is refused; same instance name makes the room guest refuse with `own_org`.
- Stacks are `--stack=<name>`. Each has its own data folder (`stack-<name>` beside the main one), its own ports and Docker namespace. The main Orcie (8088) is untouched. The server key is shared by all Orcies on the machine (expected, per D48).
- Stack commands refused: `autostart`, `watch`, `update`, `--server`.
- Use two browser profiles (or one normal and one private window) so the two sign-ins don't share cookies.

Shorthand: `A=--stack=walka200`, `B=--stack=walkb200`.

## 1. Set up both stacks

```
orcie setup --stack=walka200
orcie setup --stack=walkb200
orcie status --stack=walka200
orcie status --stack=walkb200
```

Expected: each setup ends with the stack's own web address (`http://localhost:<port>`; port 18000+ derived from the name, different for A and B, never 8088) and a sign-in hint that repeats `--stack=<name>`. `status` shows running, same port as setup printed. Note both ports: **PA** and **PB**.

If either command asks for the Claude login, do it once per stack **(you)**; the agents need it in step 5.

## 2. Link each stack to the cloud and claim a name

For A, in the browser open `http://localhost:PA`, then Settings, the "Automapal cloud" section:

1. Click Connect **(you)**. Sign in as Alice on Google.
2. Expected: the section now shows connected as `alice@…`, and a name box.
3. Type `walka200`, click "Claim name".
4. Expected: the address `https://walka200.user.orcie.automapal.com` with a copy button.

Repeat on `http://localhost:PB` as Bob with `walkb200`.

Check from the shell. `GET /api/connect/name` is only the "is this name free" check (it needs `?name=` and answers `available`), so it does not show your own name. Use `node scripts/walk-200.mjs link walka200 walkb200` (it signs in to each stack with `orcie signin` and reads `GET /api/cloud`: `registered: true` and an `instanceId`). The name itself shows on the page as the address above. If a step fails, the page shows a plain reason; copy it.

## 3. Request (A asks B)

On A: Settings, "Link with another Orcie", placeholder "Its name, like ann". Type `walkb200`, click "Invite".

Expected on A: "Invite sent to walkb200. When they open it, a code will show here for you both to compare."

On B: within a few seconds the Needs you bell shows 1, and Settings shows "walka200 wants to connect with your Orcie." with Accept and Decline. (*check*: it may need a reload of Settings.)

## 4. Approve with the check code

1. Before anyone accepts, A and B each show a 6-digit code. "Check this code matches the one on their screen before you accept."
2. **(you)** Compare the two codes. They must be identical. Note the digits. (The code goes away once B accepts, so read it first.)
3. On B click **Accept**. B shows "Waiting for walka200 to finish pairing.", then wait.

Expected: both sides say "… linked with this Orcie. It's in the list of Other Orcies below." The other Orcie appears under Other Orcies on each page.

API check (either side): `curl -s http://localhost:PA/api/peers` lists one peer, name `walkb200`; B lists `walka200`.

Negative checks (quick, optional):
- Decline on a second invite: A shows "Not accepted". Re-inviting the same name after a decline is limited (5/day, 50 total, 7d).
- A mismatched code must not link. Don't force this one by hand.

## 5. Share a room and have an agent answer on each side

Each stack already has its default agent from setup (*check* the name in the sidebar; call them **agA** and **agB** below).

1. On A: create a room "walk200" (New room), add agA.
2. In the room, add the other Orcie: invite `walkb200` to the room. A shows it as pending.
3. On B: the room invite appears as pending (Needs you). Accept it. B now shows the room "walk200".
4. On B: in that room, add agB (mirror an agent into the room).
5. On A, post: `@agA say "hello from A" and ask @agB what 2+2 is`.
6. On B, post in the same room: `@agB say "hello from B"`.

Expected: both pages show the same room. agA answers on A's side. agB answers on B's side (B's agent runs on B, not on A). Messages posted on one side appear on the other within seconds. No loop of agents answering each other.

Pass needs one answer from each side. Record who posted and which side each answer came from.

**By script instead of steps 1-6:** `node scripts/walk-200.mjs room walka200 walkb200` (`AGENT_A=<name>` / `AGENT_B=<name>` pick agents by name; the default is each stack's first agent; `WALK_WAIT_MS` sets the wait for each answer, default 180000). It makes the same calls the #223 pass did:

| What | Call | Expected |
|---|---|---|
| A makes the room with agA | `POST /api/rooms {title:"walk200", agentIds:[agA]}` | 201 with the room id |
| A shares it with B | `POST /api/conversations/<room>/peers {peerId}` | 200 |
| B sees the invite | `GET /api/peers/rooms/pending` | an `invite` item for that room id, within 60s |
| B accepts | `POST /api/peers/rooms/pending/<id>/answer {accept:true}` | 200 |
| B has its copy | `GET /api/conversations` | an entry with `mirror` (host org = A's name, `active`) |
| B adds agB | `POST /api/conversations/<mirror>/mirror/agents {agentId}` | 200 |
| A asks agA, then B asks agB | `POST /api/conversations/<id>/messages {text, clientMessageId}` | 201 each |

Then it waits for agA's answer on A (an agent message with no `senderOrg`) and for the same text on B's copy, and then for agB's answer seen on A (its `senderOrg` is B's org) and on B. `@agA` / `@agB` reach the poster's own Orcie's agent even when both default agents have the same name (D111). It prints `step 5 pass|fail: …` lines and exits 1 on the first failure. Still look at both pages for an agent loop.

## 6. Reset both

Reset releases the cloud name first. Do B, then A:

```
orcie reset --stack=walkb200
orcie reset --stack=walka200
```

Expected: each prints that it released the cloud name, then that it removed only that stack (data folder and its Docker bits). It does not touch images, the server key, the login item or the VM. Answer the confirm prompt **(you)**. If the cloud is unreachable, `--offline` skips the release, but then the name stays claimed until it expires; avoid that on production.

Verify:

```
orcie status --stack=walka200   # not set up / not running
orcie status                    # the main Orcie is still up on 8088
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8088/api/health   # 200 (*check* path)
```

Also open `https://walka200.user.orcie.automapal.com` in a browser: it should no longer answer as an Orcie (name released). Try claiming `walka200` again from any Orcie if you want to prove the release; do not leave it claimed.

## What to post

One line per step: `step N pass|fail: <what showed>`, then `#200 two-instance walk passed <version> <sha>` or the first failing step with the page text or `curl` output. Redact tokens; the 6-digit code is fine to quote once the pairing is done.

## Open points to watch

- Same Google account on both stacks (step 0): note whether it was accepted.
- Whether the second stack's Docker namespace and ports start with the first running (D48).
- Whether the room guest side stays under the limits (5 invites/day) if you rerun: reruns the same day may hit 5/day. Use new names, not new accounts.

[automapal-orcie-be-2] (script and step 2 fix: [automapal-orcie-be-4]; step 5 `room` and the CSRF fix: [automapal-orcie-be-2])
