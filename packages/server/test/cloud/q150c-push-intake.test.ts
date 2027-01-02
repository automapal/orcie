// [automapal-orcie-fe-3] Q150c (#2038 §5): what the instance does with a chat push: refusals before and after the envelope check,
// holding until PUSH_DONE, delivery as a cloud request, and done_lost on a drop.
import { describe, expect, it } from "vitest";
import { CLOUD_HEADERS, createCloudPushIntake, HELD_PUSHES_MAX, type CloudBinding, type CloudPushDeps } from "../../src/domain/cloud-push-intake.js";
import type { PushClaims } from "../../src/domain/cloud-push.js";

const BODY = Buffer.from(JSON.stringify({ type: "MESSAGE", text: "hi" }));
const BINDING: CloudBinding = { pluginId: "chat", bindingId: "b1", bindingRef: "bref_1", reach: "cloud", space: "spaces/AAA", state: "on", hook: "events" };

function world(o: { shared?: boolean; live?: boolean; pair?: boolean; binding?: Partial<CloudBinding> | null; claims?: Partial<PushClaims>; verify?: CloudPushDeps["verify"]; hookFails?: boolean } = {}) {
  const audits: string[] = [];
  const opened: unknown[][] = [];
  const hooks: unknown[][] = [];
  const pairs: PushClaims[] = [];
  let verified = 0;
  const claims: PushClaims = { jti: "j".repeat(24), exp: 1, kind: "event", provider: "chat-test", space: "spaces/AAA", bindingRef: "bref_1", ...o.claims };
  const deps: CloudPushDeps = {
    verify: o.verify ?? (() => { verified++; return { ok: true, value: claims }; }),
    hasSharedBinding: () => o.shared ?? true,
    hasLiveCode: () => o.live ?? false,
    cloudBinding: (ref) => (o.binding === null ? undefined : ref === "bref_1" ? { ...BINDING, ...o.binding } : undefined),
    openRequest: (...a) => { opened.push(a); return "req_1"; },
    hookRequest: async (...a) => { hooks.push(a); if (o.hookFails) throw new Error("boom"); return { ok: true }; },
    ...(o.pair ? { pair: (c: PushClaims) => { pairs.push(c); } } : {}),
    audit: (kind, detail) => { expect(kind).toBe("channel.cloud_push"); audits.push(detail); },
  };
  return { intake: createCloudPushIntake(deps), audits, opened, hooks, pairs, verified: () => verified };
}

describe("a chat push from the cloud", () => {
  it("no shared-mode binding and no live pair code: no_binding before the envelope is looked at", () => {
    const w = world({ shared: false });
    expect(w.intake.onPush("env", BODY)).toEqual({ code: "no_binding" });
    expect(w.verified()).toBe(0);
    expect(w.audits).toEqual([]);
    // A live code alone doesn't open the door while pairing isn't wired (no `pair` dep).
    const w2 = world({ shared: false, live: true });
    expect(w2.intake.onPush("env", BODY)).toEqual({ code: "no_binding" });
    expect(w2.verified()).toBe(0);
  });
  it("a refused envelope is bad_envelope, audited with its reason, and nothing is held", () => {
    const w = world({ verify: () => ({ ok: false, reason: "signature" }) });
    expect(w.intake.onPush("env", BODY)).toEqual({ code: "bad_envelope" });
    expect(w.audits).toEqual(["refused signature"]);
    expect(w.intake.heldCount()).toBe(0);
  });
  it("the binding must be shared-mode, on, with a hook, and its stored space the envelope's", () => {
    for (const b of [null, { reach: "own" as const }, { space: "spaces/BBB" }, { space: undefined }, { state: "off" }, { hook: undefined }, { bindingRef: "bref_2" }]) {
      const w = world({ binding: b });
      expect(w.intake.onPush("env", BODY), JSON.stringify(b)).toEqual({ code: "no_binding" });
      expect(w.audits[0]).toMatch(/^no_binding chat-test/);
      expect(w.intake.heldCount()).toBe(0);
    }
  });
  it("a good push is held, not delivered, until PUSH_DONE; then it reaches the plugin as a cloud request with only two headers", async () => {
    const w = world();
    expect(w.intake.onPush("env", BODY)).toEqual({ ok: true });
    expect(w.intake.heldCount()).toBe(1);
    expect(w.opened).toEqual([]);
    await w.intake.onPushDelivered("env", BODY);
    expect(w.opened).toEqual([["chat", "events", "b1", CLOUD_HEADERS, BODY, "cloud"]]);
    expect(w.hooks).toEqual([["chat", { path: "events", bindingRef: "bref_1", requestId: "req_1", headers: { "content-type": "application/json", "orcie-via": "cloud" }, body: BODY.toString("base64") }]]);
    expect(w.audits).toEqual(["delivered chat b1 via:cloud"]);
    expect(w.intake.heldCount()).toBe(0);
    await w.intake.onPushDelivered("env", BODY); // a second PUSH_DONE delivers nothing
    expect(w.hooks).toHaveLength(1);
  });
  it("a plugin that fails the hook request is audited, via:cloud", async () => {
    const w = world({ hookFails: true });
    w.intake.onPush("env", BODY);
    await w.intake.onPushDelivered("env", BODY);
    expect(w.audits).toEqual(["hook_failed chat b1 via:cloud"]);
  });
  it("RESET, a drop or no PUSH_DONE drops the held event as done_lost; an unheld one is ignored", async () => {
    const w = world();
    w.intake.onPush("a", BODY);
    w.intake.onPush("b", BODY);
    w.intake.onPushDropped("a", "reset");
    w.intake.onPushDropped("b", "no_done");
    w.intake.onPushDropped("c", "closed");
    expect(w.audits).toEqual(["done_lost reset", "done_lost no_done"]);
    await w.intake.onPushDelivered("a", BODY);
    expect(w.hooks).toEqual([]);
  });
  it(`at most ${HELD_PUSHES_MAX} wait at once: the oldest goes first, as done_lost`, async () => {
    const w = world();
    for (let i = 0; i <= HELD_PUSHES_MAX; i++) w.intake.onPush(`e${i}`, BODY);
    expect(w.intake.heldCount()).toBe(HELD_PUSHES_MAX);
    expect(w.audits).toEqual(["done_lost evicted"]);
    await w.intake.onPushDelivered("e0", BODY);
    expect(w.hooks).toEqual([]);
    await w.intake.onPushDelivered(`e${HELD_PUSHES_MAX}`, BODY);
    expect(w.hooks).toHaveLength(1);
  });
  it("a pair push is held only while a pair code is live, and goes to pairing, not to a plugin", async () => {
    const off = world({ pair: true, live: false, shared: true, claims: { kind: "pair", bindingRef: undefined } });
    expect(off.intake.onPush("p", BODY)).toEqual({ code: "no_binding" });
    const on = world({ pair: true, live: true, shared: false, claims: { kind: "pair", bindingRef: undefined } });
    expect(on.intake.onPush("p", BODY)).toEqual({ ok: true });
    await on.intake.onPushDelivered("p", BODY);
    expect(on.pairs.map((c) => c.kind)).toEqual(["pair"]);
    expect(on.hooks).toEqual([]);
  });
});
