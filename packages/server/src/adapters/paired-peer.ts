// D101: a D98 pairing that reached `paired` is also a C2 peer (the row a relay pairing makes once both owners confirmed; the owner
// confirmed here by accepting the code), so a room can be shared over it. Two steps: `pairedPeerRefusal` before the pin (nothing is
// written when it says no), `addPairedPeer` after it. An existing peer is never changed.
import { randomUUID } from "node:crypto";
import { PEER_LIMITS } from "@orcie/contract";
import { instanceIdOf } from "./peer-identity.js";
import { cleanPeerName } from "./peer-link.js";
import type { PeerStore } from "./sqlite-peers.js";

type Paired = { name: string; publicKey: Uint8Array };
const existing = (s: PeerStore, key: Buffer) => s.byKey(key) ?? s.byInstance(instanceIdOf(key));

/** "conflict": another peer holds relay:<name> with a different key. "full": a new peer would pass PEER_LIMITS.peersMax. */
export function pairedPeerRefusal(s: PeerStore, p: Paired): "conflict" | "full" | undefined {
  const key = Buffer.from(p.publicKey), address = `relay:${p.name}`;
  if (s.peers().some((r) => r.state !== "cut" && r.address === address && !r.key.equals(key))) return "conflict";
  if (!existing(s, key) && s.peers().filter((r) => r.state !== "cut").length >= PEER_LIMITS.peersMax) return "full";
  return undefined;
}

/** Adds the active peer unless one with this key (or instance id) exists. True when a row was added. */
export function addPairedPeer(s: PeerStore, p: Paired, at: Date): boolean {
  const key = Buffer.from(p.publicKey);
  if (existing(s, key)) return false;
  s.addPeer({ id: `peer_${randomUUID().replace(/-/g, "").slice(0, 20)}`, instanceId: instanceIdOf(key), name: cleanPeerName(p.name), key, address: `relay:${p.name}`,
    state: "active", confirmedByMe: true, confirmedByPeer: true, createdAt: at.toISOString() });
  return true;
}
