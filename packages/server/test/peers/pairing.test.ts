import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign, verify, randomBytes, createPublicKey, type KeyObject } from "node:crypto";
import { createPairing, PairingError, type FrameKind, type NameKey, type PairingPorts } from "../../src/domain/pairing.js";

interface Frame { inviteId: string; kind: FrameKind; from: string; payload: Record<string, string> }
const raw = (k: KeyObject) => (k.export({ format: "der", type: "spki" }) as Buffer).subarray(-32);
const spki = (pub: Uint8Array) => createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub)]), format: "der", type: "spki" });

function node(name: string, world: World) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pins = new Map<string, Uint8Array>();
  const audit: string[] = [];
  const out: Frame[] = [];
  const n = { name, key: raw(publicKey), pins, audit, out, declined: [] as string[], cancelled: [] as string[], changes: 0 } as any;
  const ports: PairingPorts = {
    now: () => world.t,
    random: (k) => randomBytes(k),
    newId: () => "inv" + ++world.seq,
    myName: () => n.myName ?? name,
    myKey: () => n.key,
    sign: (m) => sign(null, Buffer.from(m), privateKey),
    verify: (k, m, s) => { try { return verify(null, Buffer.from(m), spki(k), Buffer.from(s)); } catch { return false; } },
    statement: async (nm) => world.names.get(nm) && ({ ...world.names.get(nm)!, ...(world.lie?.[nm] ?? {}) }),
    send: async (to, kind, inviteId, payload) => { if (world.block) throw new PairingError(world.block); const f = { inviteId, kind, from: name, payload }; out.push(f); world.queue.push({ to, f }); },
    decline: async (id) => { n.declined.push(id); },
    cancel: async (id) => { n.cancelled.push(id); },
    pin: (p) => { const e = pins.get(p.name); if (e && Buffer.compare(Buffer.from(e), Buffer.from(p.publicKey)) !== 0) return false; pins.set(p.name, p.publicKey); return true; },
    audit: (e) => { audit.push(e); },
    changed: () => { n.changes++; },
  };
  n.p = createPairing(ports);
  world.nodes.set(name, n);
  world.names.set(name, { name, publicKey: n.key, instanceId: "i-" + name });
  return n as { name: string; key: Uint8Array; pins: Map<string, Uint8Array>; audit: string[]; out: Frame[]; declined: string[]; cancelled: string[]; changes: number; p: ReturnType<typeof createPairing>; myName?: string };
}
class World {
  t = 1_000_000; seq = 0; names = new Map<string, NameKey>(); nodes = new Map<string, any>();
  queue: { to: string; f: Frame }[] = []; block?: any; lie?: Record<string, Partial<NameKey>>;
  tamper?: (f: Frame) => Frame | undefined;
  async pump() {
    while (this.queue.length) {
      const { to, f } = this.queue.shift()!;
      const g = this.tamper ? this.tamper(f) : f;
      if (g) await this.nodes.get(to).p.onFrame(g);
    }
  }
}
const setup = () => { const w = new World(); return { w, a: node("alpha", w), b: node("beta", w) }; };
const get = (n: any, id?: string) => n.p.list().find((v: any) => !id || v.id === id);

async function toCode() {
  const s = setup();
  const v = await s.a.p.start("beta");
  await s.w.pump();
  return { ...s, id: v.id };
}

describe("D98 pairing state machine", () => {
  it("pairs end to end, both see the same code, both pin", async () => {
    const { w, a, b, id } = await toCode();
    expect(get(a).state).toBe("code");
    expect(get(b).state).toBe("code");
    expect(get(a).code).toMatch(/^\d{6}$/);
    expect(get(a).code).toBe(get(b).code);
    expect(a.pins.size).toBe(0); expect(b.pins.size).toBe(0);
    await b.p.accept(id); await w.pump();
    expect(get(a).state).toBe("paired"); expect(get(b).state).toBe("paired");
    expect(Buffer.from(a.pins.get("beta")!)).toEqual(Buffer.from(b.key));
    expect(Buffer.from(b.pins.get("alpha")!)).toEqual(Buffer.from(a.key));
  });
  it("sender shows waiting and no code before B responds; receiver sees nothing before the code", async () => {
    const { w, a, b } = setup();
    await a.p.start("beta");
    expect(get(a).state).toBe("waiting"); expect(get(a).code).toBeUndefined();
    expect(b.p.list()).toHaveLength(0);
    await w.pump();
  });
  it("a second Accept while confirming sends no second frame", async () => {
    const { b, id } = await toCode();
    await b.p.accept(id);
    await b.p.accept(id);
    expect(b.out.filter((f) => f.kind === "confirm")).toHaveLength(1);
  });
  it("two concurrent Accepts send exactly one confirm", async () => {
    const { b, id } = await toCode();
    await Promise.all([b.p.accept(id), b.p.accept(id)]);
    expect(b.out.filter((f) => f.kind === "confirm")).toHaveLength(1);
  });
  it("accept before the code exists is refused", async () => {
    const { w, a, b } = setup();
    const v = await a.p.start("beta");
    w.queue.shift(); // B has not seen the invite yet
    await expect(b.p.accept(v.id)).resolves.toBeUndefined();
  });
  it("start refuses without a name, to self, and to an unknown name", async () => {
    const { a } = setup();
    a.myName = "";
    await expect(a.p.start("beta")).rejects.toMatchObject({ code: "no_name" });
    a.myName = "alpha";
    await expect(a.p.start("alpha")).rejects.toMatchObject({ code: "self_invite" });
    await expect(a.p.start("nobody")).rejects.toMatchObject({ code: "name_unknown" });
  });
  it("cloud errors from send reach the caller and record nothing", async () => {
    const { w, a } = setup();
    w.block = "already_open";
    await expect(a.p.start("beta")).rejects.toMatchObject({ code: "already_open" });
    expect(a.p.list()).toHaveLength(0);
  });
  it("if B cannot send respond, onFrame fails (the frame is not consumed), no row is left, and the same frame works on a retry", async () => {
    const { w, a, b } = setup();
    const v = await a.p.start("beta");
    const { f } = w.queue.shift()!;
    w.block = "cloud_unreachable";
    await expect(b.p.onFrame(f)).rejects.toMatchObject({ code: "cloud_unreachable" });
    expect(b.p.list()).toHaveLength(0);
    w.block = undefined;
    await b.p.onFrame(f); await w.pump();
    expect(get(a, v.id).state).toBe("code"); expect(get(b, v.id).state).toBe("code");
    expect(get(a, v.id).code).toBe(get(b, v.id).code);
  });
  it("if the cloud already has or has ended the invite (invite_ended on respond), the frame is done: no error, no row", async () => {
    const { w, a, b } = setup();
    await a.p.start("beta");
    const { f } = w.queue.shift()!;
    w.block = "invite_ended";
    await expect(b.p.onFrame(f)).resolves.toBeUndefined();
    expect(b.p.list()).toHaveLength(0);
  });
  it("a decline is final: Accept after Decline is invite_ended and sends no confirm", async () => {
    const { w, a, b, id } = await toCode();
    expect(await b.p.decline(id)).toBe(true);
    await expect(b.p.accept(id)).rejects.toMatchObject({ code: "invite_ended" });
    expect(b.out.filter((f) => f.kind === "confirm")).toHaveLength(0);
    expect(get(b, id).state).toBe("declined");
  });
  it("B's key in respond that differs from its statement fails A, nothing pinned", async () => {
    const { w, a, b } = setup();
    w.tamper = (f) => f.kind === "respond" ? { ...f, payload: { ...f.payload, key: Buffer.alloc(32, 7).toString("base64url") } } : f;
    await a.p.start("beta"); await w.pump();
    expect(get(a).state).toBe("failed"); expect(a.pins.size).toBe(0);
    void b;
  });
  it("a reveal that does not match the commit fails B and is audited", async () => {
    const { w, a, b } = setup();
    w.tamper = (f) => f.kind === "reveal" ? { ...f, payload: { ...f.payload, nonce: Buffer.alloc(16, 1).toString("base64url") } } : f;
    await a.p.start("beta"); await w.pump();
    expect(get(b).state).toBe("failed"); expect(b.audit).toContain("pairing.commit_mismatch"); expect(b.pins.size).toBe(0);
  });
  it("a reveal with a key that is not A's statement key fails B", async () => {
    const { w, a, b } = setup();
    w.lie = { alpha: { publicKey: Buffer.alloc(32, 5) } }; // the cloud statement says another key than A committed to
    await a.p.start("beta"); await w.pump();
    expect(get(b).state).toBe("failed");
  });
  it.each([["key", 31], ["key", 33], ["nonce", 15], ["nonce", 17]] as const)("a %s of %i bytes is refused", async (field, len) => {
    const { w, a } = setup();
    w.tamper = (f) => f.kind === "respond" ? { ...f, payload: { ...f.payload, [field]: Buffer.alloc(len, 2).toString("base64url") } } : f;
    await a.p.start("beta"); await w.pump();
    expect(get(a).state).toBe("failed");
  });
  it("a bad confirm signature fails A and sends no ack", async () => {
    const { w, a, b, id } = await toCode();
    w.tamper = (f) => f.kind === "confirm" ? { ...f, payload: { sig: Buffer.alloc(64, 3).toString("base64url") } } : f;
    await b.p.accept(id); await w.pump();
    expect(get(a).state).toBe("failed"); expect(a.out.some((f) => f.kind === "ack")).toBe(false); expect(a.pins.size).toBe(0);
  });
  it("a bad ack signature fails B, nothing pinned, no ready", async () => {
    const { w, a, b, id } = await toCode();
    w.tamper = (f) => f.kind === "ack" ? { ...f, payload: { sig: Buffer.alloc(64, 3).toString("base64url") } } : f;
    await b.p.accept(id); await w.pump();
    expect(get(b).state).toBe("failed"); expect(b.pins.size).toBe(0); expect(b.out.some((f) => f.kind === "ready")).toBe(false);
  });
  it("A pins only on ready, not on its own ack", async () => {
    const { w, a, b, id } = await toCode();
    w.tamper = (f) => f.kind === "ready" ? undefined : f;
    await b.p.accept(id); await w.pump();
    expect(a.pins.size).toBe(0); expect(get(a).state).not.toBe("paired");
  });
  it("frames out of order, from a stranger, or for an unknown invite are dropped", async () => {
    const { a, b, id } = await toCode();
    await b.p.onFrame({ inviteId: id, kind: "ack", from: "alpha", payload: { sig: "x" } }); // B is in code, not confirming
    expect(get(b).state).toBe("code");
    await a.p.onFrame({ inviteId: id, kind: "ready", from: "beta", payload: {} }); // A is in code, not acked
    expect(get(a).state).toBe("code"); expect(a.pins.size).toBe(0);
    await a.p.onFrame({ inviteId: id, kind: "confirm", from: "mallory", payload: { sig: "x" } });
    expect(get(a).state).toBe("code");
    await a.p.onFrame({ inviteId: "nope", kind: "ready", from: "beta", payload: {} });
    expect(a.pins.size).toBe(0);
  });
  it("a second respond to the same invite is dropped", async () => {
    const { a, b, id } = await toCode();
    const before = get(a).code;
    await a.p.onFrame({ inviteId: id, kind: "respond", from: "beta", payload: { key: Buffer.from(b.key).toString("base64url"), nonce: Buffer.alloc(16, 4).toString("base64url") } });
    expect(get(a).code).toBe(before);
  });
  it("an existing pin to a different key is never replaced", async () => {
    const { w, a, b, id } = await toCode();
    a.pins.set("beta", Buffer.alloc(32, 8));
    await b.p.accept(id); await w.pump();
    expect(get(a).state).toBe("failed");
    expect(Buffer.from(a.pins.get("beta")!)).toEqual(Buffer.alloc(32, 8));
  });
  it("the name in a frame's sender is checked against the statement, not trusted", async () => {
    const { w, a, b } = setup();
    w.names.set("alpha", { name: "gamma", publicKey: a.key, instanceId: "x" }); // statement for the name returns another name
    await a.p.start("beta"); await w.pump();
    expect(b.p.list()).toHaveLength(0);
    expect(b.out).toHaveLength(0); // B never answered an invite whose statement name does not match the sender
  });
  it("B never replaces its own existing pin for A either", async () => {
    const { w, a, b, id } = await toCode();
    b.pins.set("alpha", Buffer.alloc(32, 8));
    await b.p.accept(id); await w.pump();
    expect(get(b).state).toBe("failed");
    expect(Buffer.from(b.pins.get("alpha")!)).toEqual(Buffer.alloc(32, 8));
    expect(b.out.some((f) => f.kind === "ready")).toBe(false);
    void a;
  });
  it("decline is receiver-only and cancel is sender-only; decline tells only the cloud", async () => {
    const { w, a, b, id } = await toCode();
    expect(await a.p.decline(id)).toBe(false);
    expect(await b.p.cancel(id)).toBe(false);
    expect(await b.p.decline(id)).toBe(true);
    expect(b.declined).toEqual([id]); expect(get(b).state).toBe("declined");
    expect(get(a).state).toBe("code"); // A is not told
    await w.pump();
  });
  it("cancel by A ends B's invite through the mailbox ended list", async () => {
    const { a, b, id } = await toCode();
    expect(await a.p.cancel(id)).toBe(true);
    expect(a.cancelled).toEqual([id]); expect(get(a).state).toBe("cancelled");
    b.p.ended([id]);
    expect(get(b).state).toBe("failed");
    await expect(b.p.accept(id)).rejects.toMatchObject({ code: "invite_ended" });
  });
  it("invites expire after 7 days", async () => {
    const { w, a, b } = await toCode();
    w.t += 7 * 24 * 3600_000 + 1;
    expect(get(a).state).toBe("not_accepted");
    expect(get(b).state).toBe("failed");
  });
  it("at most five pending incoming invites; the sixth is ignored", async () => {
    const w = new World(); const b = node("beta", w);
    for (let i = 0; i < 6; i++) { const a = node("a" + i, w); await a.p.start("beta"); await w.pump(); }
    expect(b.p.list()).toHaveLength(5);
  });
  it("onChange fires on every state change", async () => {
    const { w, a, b, id } = await toCode();
    const n = b.changes;
    await b.p.accept(id); await w.pump();
    expect(b.changes).toBeGreaterThan(n);
    expect(a.changes).toBeGreaterThan(0);
  });
});
