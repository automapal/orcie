# Two local Orcie servers, paired (e2e-pair)

For checking a feature that needs two orgs (C2 pairing, C3 shared agents) in a real browser, outside the Playwright suite. Two servers
on one machine, A and B, paired through the real owner routes. Nothing is mocked. [automapal-orcie-fe-2]

## Start both

Build first (`npm run build`), then, with `TMPDIR` on an exec-able disk:

```sh
start() { n=$1; o=$2   # n = a|b, o = 0|1
  ORCIE_SHARED_AGENTS=1 ORCIE_TEST_LOGIN=1 ORCIE_WEB_DIR=apps/web/dist ORCIE_DATA_DIR=$TMPDIR/c3$n \
  ORCIE_PORT=$((8098+o)) ORCIE_PEER_PORT=$((7798+o)) ORCIE_EXTERNAL_PORT=$((7898+o)) \
  setsid nohup node --no-warnings packages/server/dist/main.js > $TMPDIR/c3$n.log 2>&1 & }
start a 0; start b 1
```

A is `http://127.0.0.1:8098`, B is `:8099`. `ORCIE_TEST_LOGIN=1` allows `POST /api/test/login {"as":"owner"}` with
`Authorization: Bearer <datadir>/service-token` (use the file, never print it); the cookie plus `x-csrf-token` from `GET /api/session` then
drive the owner routes. Drop `ORCIE_SHARED_AGENTS=1` for a pairing-only check. A restart keeps the pairing; wait until both sides show
`connected: true` in `GET /api/peers` before testing.

## Pair them (once per data dir)

Save as `pair.mjs`, run `A_DIR=$TMPDIR/c3a B_DIR=$TMPDIR/c3b node pair.mjs` (replace the two `$A_DIR`/`$B_DIR` strings with `process.env`
if you like). A makes a code, B accepts it and confirms the fingerprint, A confirms.

```js
import { readFileSync } from "node:fs";
async function owner(port, dir) {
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
const A = await owner(8098, "$A_DIR"), B = await owner(8099, "$B_DIR");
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
console.log("A agents:", JSON.stringify((await A.call("GET", "/api/agents")).map?.((a) => [a.id, a.name]) ?? "?"));
console.log("A shared-agents:", JSON.stringify(await A.call("GET", `/api/peers/${pa.id}/shared-agents`)));
```

## Share an agent (C3)

A shares `echo` with B at `PUT /api/peers/<A's peer id>/shared-agents/echo {"budgetPct": 20}` (`DELETE` unshares). B lists it at
`GET /api/peers/<B's peer id>/agents` and messages it with `POST .../agents/<ref>/messages {"text"}` (202 `{dmId}`; poll the `GET`).
To force a refusal, also `PUT /api/agents/echo/limits {"dailyTokens":1000,"dailyActions":1}` on A and share at `budgetPct: 1`.
The share step, run against B, looks like:

```js
import { readFileSync } from "node:fs";
const base = "http://127.0.0.1:8099", token = readFileSync("/data/tmp/c3b/service-token", "utf8").trim();
const l = await fetch(`${base}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0];
const s = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
const h = { cookie, "x-csrf-token": s.csrfToken, "content-type": "application/json" };
const peers = (await (await fetch(`${base}/api/peers`, { headers: h })).json()).peers;
console.log("B peers", peers.map((p) => [p.id, p.state, p.connected]));
const r = await fetch(`${base}/api/peers/${peers[0].id}/shared-agents/echo`, { method: "PUT", headers: h, body: JSON.stringify({ budgetPct: 20 }) });
console.log("B share echo:", r.status, await r.text());
```

## Not covered here

Sharing a room (C4) is not scripted: use the same login helper, then the room's share routes (see docs/design). Reset by stopping both
servers and deleting the two data dirs.
