import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { PEER_LIMITS } from "@orcie/contract";
import { openSqlitePeers } from "../../src/adapters/sqlite-peers.js";
import { addPairedPeer, pairedPeerRefusal } from "../../src/adapters/paired-peer.js";

let dir = "", db: ReturnType<typeof openSqlitePeers> | undefined;
const open = () => { dir = mkdtempSync(join(tmpdir(), "orcie-pp-")); db = openSqlitePeers(dir, "w"); return db; };
afterEach(() => { db?.close(); db = undefined; rmSync(dir, { recursive: true, force: true }); });
const peer = (name: string) => ({ name, publicKey: randomBytes(32) });
const at = new Date("2026-12-09T00:00:00Z");

describe("D101 a D98 pairing becomes a C2 peer", () => {
  it("adds one active, both-confirmed relay:<name> peer with the pinned key", () => {
    const s = open(), p = peer("beta");
    expect(addPairedPeer(s, p, at)).toBe(true);
    const row = s.peers();
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ state: "active", address: "relay:beta", confirmedByMe: true, confirmedByPeer: true });
    expect(row[0]!.key.equals(Buffer.from(p.publicKey))).toBe(true);
  });
  it("is idempotent and leaves an existing peer with that key exactly as it was (address included)", () => {
    const s = open(), p = peer("beta");
    addPairedPeer(s, p, at);
    s.update(s.peers()[0]!.id, { address: "relay:old-name" });
    expect(addPairedPeer(s, p, at)).toBe(false);
    expect(s.peers()).toHaveLength(1);
    expect(s.peers()[0]!.address).toBe("relay:old-name");
    expect(pairedPeerRefusal(s, p)).toBeUndefined();
  });
  it("refuses when another peer holds the name with a different key, and adds nothing", () => {
    const s = open();
    addPairedPeer(s, peer("beta"), at);
    expect(pairedPeerRefusal(s, peer("beta"))).toBe("conflict");
    expect(s.peers()).toHaveLength(1);
  });
  it("a cut peer under that name does not block a new pairing", () => {
    const s = open();
    addPairedPeer(s, peer("beta"), at); s.update(s.peers()[0]!.id, { state: "cut" });
    expect(pairedPeerRefusal(s, peer("beta"))).toBeUndefined();
  });
  it("refuses a new peer past PEER_LIMITS.peersMax, but not one that already exists", () => {
    const s = open(); const first = peer("p0");
    for (let i = 0; i < PEER_LIMITS.peersMax; i++) addPairedPeer(s, i === 0 ? first : peer(`p${i}`), at);
    expect(pairedPeerRefusal(s, peer("extra"))).toBe("full");
    expect(pairedPeerRefusal(s, first)).toBeUndefined();
  });
});
