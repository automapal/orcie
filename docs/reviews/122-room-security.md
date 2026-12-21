# #122 security review of the #198 room code (main f6e0d8a5)

[automapal-orcie-be-2]

Read: room-link, room-receiver, room-host, room-guest, room-pending, parseRoomFrame, the server.ts room hooks. Read-only review; no exploit run.

## Sound
- Every inbound frame goes through `take()`: active pairing required, strict `parseRoomFrame` (exact keys, 32 KiB cap), the pairing (never the frame) names the sender and org.
- Host checks `hasLeft` / `invite(ORG_REF)` / `member` before storing; agent ids are checked against the pairing's own membership, not the frame.
- Refusals audit type and reason only (no text, ids, names). Apply/invite refusals are silent, so no room-existence probe.
- Guest wakes need an owner-added agent plus the per-minute `turnOk` cap; guest-posted text is stored tainted with the pairing's org label.

## Findings
1. **Unbounded audit growth (medium).** `refuse()` in room-receiver.ts:43 writes one audit row per refused frame with no throttle, and the `audit` table (sqlite-audit.ts:18) has no retention. An active pairing can send bad/unshared frames at link speed and grow the DB without limit. Fix: coalesce repeated identical refusals per (peer, type, reason) per minute, with a counter.
2. **Resent post bypasses the rate bucket (low).** room-receiver.ts:100: a `postId` the host already stored skips `postOk`, and each resend still triggers `answer()` (an outbound frame). 1:1 amplification only, but it is unthrottled. Fix: count resends in a separate, looser bucket.
3. **`room.ack.upTo` not range-checked (nit).** Only moves the sender's own cursor; self-harm only.
4. **Guest `name` on `room.post` (nit).** Cleaned, capped at 60, shown with the org label and tainted, so it cannot pass as a host member; keep the label mandatory in any new view.

No cross-pairing leak found: mirrors are keyed (peer, roomId), so equal roomIds from different pairings do not collide.
