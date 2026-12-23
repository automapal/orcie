# Walk #223: C2 direct pairing between two real machines (same LAN, or Tailscale)

[automapal-orcie-be-3] For the commander. This closes the GAPS row "C2 direct pairing over LAN/Tailscale (D44)". Needs two real
machines (A and B), each with the installed build (`orcie --version`, the same version on both), one owner each, and the Claude
login on both so the agents can answer. I wrote this from the code on main (55d1b86e) and have not run it. The Expected lines
are what the code and the web i18n (`apps/web/src/i18n/en.json`) say. Anything marked *check* I could not confirm from the code.
Record who ran each step, the exact text you saw, and pass, fail or skip. Never paste tokens, codes or fingerprints into a room.

**Pass:** A and B pair directly (code, then fingerprint on both, then mutual TLS on the peer port). A room on A is shared with B.
One agent from A and one from B both answer in it. A cut ends it on both sides, and a restart does not bring it back.

## 0. The automatic part (one process, no network needed)
```
cd <repo> && TMPDIR=<a dir that allows exec> npx vitest run packages/server/test/lan/c2-lan-pairing.test.ts
```
Expected: it passes. Two instances run in one process with LAN https on. Each one does code → accept → fingerprint confirm →
share → a message each way → cut. This covers the protocol. The real network, the firewall and the clocks are what the rest of
this walk checks.

## 1. Before you start
- **Which network.** Same LAN: both machines have a private address (10/8, 172.16/12 or 192.168/16) on a real interface.
  Tailscale: both are on the same tailnet (100.64/10). Write down both addresses: **IPA** and **IPB**.
- **Clocks.** Both machines must be within 5 minutes of each other. Otherwise pairing fails with "The other Orcie stopped
  answering. Check that both computers' clocks are right…".
- **Port.** The peer port is 7792 (`ORCIE_PEER_PORT`) and must be reachable from A to B and from B to A. *check*: on a Mac the
  application firewall may ask to allow incoming connections for `node`. Allow it, and record whether it asked.
- **Sign-in over https only.** Pairing routes are refused on plain-http LAN (D144: codes, accept, cut and share are secret
  routes; confirm and reject are power routes). Use the https link from `orcie lan link`, or `localhost`.
- **Two owners.** Use one browser per machine, or two browser profiles.

## 2. Turn LAN on and check the peer listener's address (both machines)
```
orcie lan on --wait
orcie lan status
orcie lan link
```
Expected: `lan status` shows https ready (*check* the exact wording). `lan link` prints a sign-in link; open it on that machine and check you are signed in.

Then, signed in, open `https://<that machine's LAN name>/api/peers/listener` (or `/api/peers/listener` on `localhost`).
- **Same LAN:** since #601 the peer listener binds to the first private IPv4 LAN address while `lan on` is saved, so no setting is
  needed. Expected: the listener shows IPA on A (IPB on B) and port 7792, **not** 127.0.0.1. If it shows 127.0.0.1, record the
  `lan status` output: it fails here.
- **Tailscale:** since be3/223-peer-env, when a machine has no private LAN IPv4 the default falls back to its first 100.64/10
  address (`lan-net.ts` `defaultPeerHost`; a private LAN address still wins if there is one). Expected: the listener shows the 100.x
  address with no setting. If the machine also has a home-network address and you want Tailscale, set it by hand: `orcie restart`
  and `orcie up` pass `ORCIE_PEER_HOST` on from the shell (`SERVER_ENV_PASSTHROUGH` in `cli/ops.ts`). *check*: the autostart
  service may not, so start it by hand.
  ```
  orcie down && ORCIE_PEER_HOST=<this machine's 100.x address> orcie up
  ```

## 3. Pair (A makes the code, B enters it)
1. On A: Settings → "Other Orcies" → "Make a pairing code". Expected: a code with a QR code and "Expires in … Waiting for the
   other Orcie…".
2. Copy the code to B by any channel you control. On B: Settings → "Other Orcies" → "Enter a code", paste it, then click
   "Connect". Expected: "Connecting…", then a fingerprint and "Check that the other Orcie, {name}, shows exactly this
   fingerprint…".
3. Compare the two fingerprints by eye. They must be the same on both screens. Click "They match" on both. Expected after the
   first: "You confirmed it. Waiting for the other owner to confirm on their side." After both: "Paired with {name}." and the
   status "Connected" on both.
4. Failure texts to record if you see them instead: "Couldn't reach the other Orcie…" (firewall, wrong address or wrong port);
   "That isn't a pairing code this Orcie can use…" (the code names a loopback or public address: see step 2); "This Orcie can't
   take pairings yet…" (no peer listener).

## 4. Share a room and get an answer from each side
1. On A: create a room with one of A's agents (Rooms → new room, add the agent). Open ⋯ → "Share this room with another Orcie
   you're paired with" → "Share with {B's name}" → "Share".
2. On B: "Room requests from other Orcies" shows "{A} invites you to the room “{room}”." Check the fingerprint shown, then click
   "Accept". Expected: the room opens on B as a mirror with "Agents from {A}".
3. On B, in the mirror: ⋯ → "Agents in this room…" → "Add my agent". Pick one of B's agents. Expected: "Your agents here: {name}".
4. On A, post a message that names no agent (it goes to every agent). Expected: A's agent and B's agent each reply, and both
   replies show on A and on B. Then post from B in the mirror. Expected: the same.
5. Record the time from post to each reply, and whether a "not delivered" or "asks to slow down" line appeared.

C3 one-to-one DMs with a shared agent (`/api/peers/:id/agents`) are not part of this walk. They are off unless the server gets
`ORCIE_SHARED_AGENTS=1`. Since be3/223-peer-env, `orcie up` passes it on from the shell (`SERVER_ENV_PASSTHROUGH` in `cli/ops.ts`),
so they stay off on an installed build unless you start it that way. Leave it unset for this walk.

## 5. Cut, then restart
1. On A: Settings → "Other Orcies" → cut the pairing with B. Expected on A: "The pairing was cut. The other Orcie can no longer
   connect." Expected on B, within a few seconds: the pairing is gone from the list (or shows cut, *check*), and the mirror
   shows "Ended: pairing cut".
2. Post in the room on A. Expected: nothing reaches B, and B's agent does not answer.
3. `orcie restart` on B, then on A. Expected: neither lists the other, and no reconnect.
4. Make a new code on A (step 3.1) and enter it on B. Expected: they pair again, and the fingerprint is the **same** as in step 3. It
   is computed from the two instance keys only, and each key persists in the data folder (`peer-key.pem`). A different fingerprint
   means a key changed: record it as a fail. Then cut that pairing too,
   so the machines are left clean.

## 6. Record it
Add a line to `docs/GAPS.md` row "C2 direct pairing over LAN/Tailscale (D44)": the commit, LAN or Tailscale, both OS versions,
and pass or fail per step. If both a LAN run and a Tailscale run pass, the row can be marked done.
