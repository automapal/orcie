# Two local Orcie servers, paired (e2e-pair)

For checking a feature that needs two orgs (C2 pairing, C3 shared agents) in a real browser, outside the Playwright suite. Two servers
on one machine, A and B, paired through the real owner routes. Nothing is mocked. [automapal-orcie-fe-2]

## Start both

Build first (`npm run build`), then, with `TMPDIR` on an exec-able disk:

```sh
start() { n=$1; o=$2   # n = a|b, o = 0|1
  ORCIE_INSTANCE_NAME=$([ $o = 0 ] && echo Alpha || echo Beta) ORCIE_SHARED_AGENTS=1 ORCIE_TEST_LOGIN=1 ORCIE_WEB_DIR=apps/web/dist ORCIE_DATA_DIR=$TMPDIR/c3$n \
  ORCIE_PORT=$((8098+o)) ORCIE_PEER_PORT=$((7798+o)) ORCIE_EXTERNAL_PORT=$((7898+o)) \
  setsid nohup node --no-warnings packages/server/dist/main.js > $TMPDIR/c3$n.log 2>&1 & }
start a 0; start b 1
```

The instances need distinct `ORCIE_INSTANCE_NAME`s (Alpha, Beta): with both named "Orcie" the guest refuses every host `room.msg` as `own_org`.
A is `http://127.0.0.1:8098`, B is `:8099`. `ORCIE_TEST_LOGIN=1` allows `POST /api/test/login {"as":"owner"}` with
`Authorization: Bearer <datadir>/service-token` (use the file, never print it); the cookie plus `x-csrf-token` from `GET /api/session` then
drive the owner routes. Drop `ORCIE_SHARED_AGENTS=1` for a pairing-only check. A restart keeps the pairing; wait until both sides show
`connected: true` in `GET /api/peers` before testing.

## One login helper

Save as `owner.mjs`. `owner("a")` or `owner("b")` logs in to that side as owner, from `A_DIR` / `B_DIR` in the environment, and returns
`call(method, path, body)` (throws on a non-2xx answer).

```js
import { readFileSync } from "node:fs";
export async function owner(side) {
  const port = side === "a" ? 8098 : 8099, dir = process.env[side === "a" ? "A_DIR" : "B_DIR"];
  if (!dir) throw new Error(`set ${side === "a" ? "A_DIR" : "B_DIR"}`);
  const base = `http://127.0.0.1:${port}`, token = readFileSync(`${dir}/service-token`, "utf8").trim();
  const l = await fetch(`${base}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0];
  const s = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
  const call = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { cookie, "x-csrf-token": s.csrfToken, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${t.slice(0, 200)}`);
    return j;
  };
  return { call };
}
```

## Pair them (once per data dir)

Save as `pair.mjs` next to `owner.mjs`; run `A_DIR=$TMPDIR/c3a B_DIR=$TMPDIR/c3b node pair.mjs`. A makes a code, B accepts it and
confirms the fingerprint, A confirms.

```js
import { owner } from "./owner.mjs";
const A = await owner("a"), B = await owner("b");
const made = await A.call("POST", "/api/peers/codes", { label: "B" });
const acc = await B.call("POST", "/api/peers/accept", { code: made.code });
const pb = acc.peer ?? acc;
console.log("B sees", pb.id, pb.state, pb.fingerprint);
await B.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
let pa;
for (let i = 0; i < 40 && !pa; i++) { pa = (await A.call("GET", "/api/peers")).peers.find((p) => p.state === "pending_confirm" || p.state === "active"); if (!pa) await new Promise((r) => setTimeout(r, 250)); }
console.log("A sees", pa.id, pa.state);
if (pa.state !== "active") await A.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
await new Promise((r) => setTimeout(r, 1500));
console.log("A:", JSON.stringify((await A.call("GET", "/api/peers")).peers.map((p) => [p.id, p.name, p.state, p.connected])));
console.log("B:", JSON.stringify((await B.call("GET", "/api/peers")).peers.map((p) => [p.id, p.name, p.state, p.connected])));
```

## Share an agent (C3)

A shares `echo` with B; B lists and messages it. Save as `share.mjs` next to `owner.mjs`, run with the same env. Set `BUDGET=1` and
`LIMIT=1` to force a refusal (A's `echo` gets `dailyTokens:1000, dailyActions:1`, shared at `budgetPct: 1`).

```js
import { owner } from "./owner.mjs";
const A = await owner("a"), B = await owner("b");
const pa = (await A.call("GET", "/api/peers")).peers[0], pb = (await B.call("GET", "/api/peers")).peers[0];
if (process.env.LIMIT) await A.call("PUT", "/api/agents/echo/limits", { dailyTokens: 1000, dailyActions: 1 });
console.log("A share echo:", JSON.stringify(await A.call("PUT", `/api/peers/${pa.id}/shared-agents/echo`, { budgetPct: Number(process.env.BUDGET ?? 20) })));
const list = await B.call("GET", `/api/peers/${pb.id}/agents`);
console.log("B sees:", JSON.stringify(list));
const ref = (list.agents ?? list)[0]?.ref ?? (list.agents ?? list)[0]?.id;
console.log("B messages:", JSON.stringify(await B.call("POST", `/api/peers/${pb.id}/agents/${ref}/messages`, { text: "hello" })));
```

The answer is 202 `{dmId}`; poll `GET /api/peers/<B's peer id>/agents/<ref>/messages` for `answered` or `refused`. `DELETE
/api/peers/<A's peer id>/shared-agents/echo` on A unshares.

## Share a room (C4)

Run on 2026-12-20 (#198), both sides with the same `echo` agent and different `ORCIE_INSTANCE_NAME`s (Alpha, Beta; otherwise the guest
refuses the host's `room.msg` as `own_org`). Host = A (owner of the room), guest = B. `c4.mjs <step> [ROOM=name]`, with `owner.mjs` from above:

```js
// c4.mjs: share | mirror | leave | cut. Run: A_DIR=... B_DIR=... ROOM=c4walk node c4.mjs share
import { owner } from "./owner.mjs";
const R = process.env.ROOM ?? "c4walk", step = process.argv[2];
const A = await owner("a"), B = await owner("b"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pa = (await A.call("GET", "/api/peers")).peers[0]; // A's peer record for B
const msgs = async (X) => (await X.call("GET", `/api/conversations/${R}/messages`)).messages.map((m) => m.text.slice(0, 40));
const id = (l) => "cm" + Date.now().toString(36) + l; // clientMessageId must be a valid id
if (step === "share") {
  await A.call("POST", "/api/rooms", { title: R, agentIds: ["echo"] }); // the id is the title
  await A.call("POST", `/api/conversations/${R}/peers`, { peerId: pa.id }); // 409 already_shared on a second run
  await sleep(2500); // B now lists a conversation with the same id and a `mirror` object
}
if (step === "mirror") {
  await B.call("POST", `/api/conversations/${R}/mirror/agents`, { agentId: "echo" }); // A's room: remoteMembers has echo/Beta
  await A.call("POST", `/api/conversations/${R}/messages`, { text: "hello from A", clientMessageId: id("A") });
  await B.call("POST", `/api/conversations/${R}/messages`, { text: "hello from B", clientMessageId: id("B") });
  await sleep(4000); console.log(await msgs(A), await msgs(B)); // both echoes on both sides, "read outside content" on the other org's lines
}
if (step === "leave") await B.call("POST", `/api/conversations/${R}/mirror/leave`, {});
if (step === "cut") await A.call("DELETE", `/api/conversations/${R}/peers/${pa.id}`);
```

What it showed (web checked with Playwright at 1280 and 390 on both sides, no horizontal overflow, owner logged in on each):

| Step | A (host) | B (guest) |
| --- | --- | --- |
| `share` | room has `sharedWith: [B]` | a `room` with the same id and `mirror: {hostOrg: "Alpha", state: "active"}`; roster shows Owner and echo of Alpha |
| `mirror` | system line "echo (Beta) joined the room.", header "2 members" | header "Shared from Alpha · your agents: echo"; both posts and both echoes arrive, other-org lines marked |
| `leave` | "echo (Beta) left the room.", "1 member" | `mirror.state: "ended"`, `ended: "left"`; header "Shared from Alpha (ended)", message box replaced by "You left this shared room. You can read what was said; nothing more arrives." |
| `cut` (fresh room; a cut after a leave is 404) | room stays, "1 member" | `ended: "removed"`; "Removed by Alpha" line, box says "The host removed your Orcie from this shared room..." |
| `archive` (`PATCH /api/rooms/<id>` `{archived:true}` on A, shared room) | audit `room.ended` per paired guest | `ended: "room_ended"`; "Ended by Alpha" line, header "Shared from Alpha (ended)", box says "The host ended this shared room...". Shots: `docs/screenshots/room-ended/` (en/zh-CN x light/dark x 1280/390). [automapal-orcie-frontend] |

The old messages stay readable on B after either end. Bug found: the ended header kept the green idle dot; fixed in the same PR
(`ChatHeader.tsx`, test in `c4-room-page.test.tsx`). Walked later for #359 (live status, 8 shots each: en/zh-CN, light/dark, 1280/390, all opened, no overflow, [automapal-orcie-frontend]):

| Step | Result |
| --- | --- |
| A holds a `Bash` turn over 3 min | B keeps "working / Bash" until the turn ends (heartbeat, #435) |
| B's agent working, seen on A | host header names it ("echo working"); at 390 the subtitle is the only indicator (avatar stack hidden), shots in `docs/screenshots/359-remote-subtitle/` |
| turn ends | both sides back to idle, no stale label |
| host removes one remote agent (`DELETE .../remote-members/<peerId>/<agentId>`) | `remoteMembers` empties, label gone on both sides |
| `pairing_cut` (`DELETE /api/peers/<id>`) | B: "Shared from Alpha (ended)", "Ended: pairing cut", host activity cleared; A: "1 member" |
| B-side browsing | not reachable by design: a guest's agents cannot use tools in another Orcie's shared room |
| `room_ended` (host archives the shared room) | B: "Ended by Alpha", "Shared from Alpha (ended)"; row `archive` above, shots in `docs/screenshots/room-ended/` |

Not walked: the roster/mention/owner-name checks (#357/#358).
A room containing an agent set to "Don't add to shared rooms" is refused with 409.

Reset by stopping both servers and deleting the two data dirs.
