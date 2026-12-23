// D142 owner bug: over the home network (plain http) `crypto.randomUUID` is undefined, and a sent message silently went nowhere.
// Author: automapal-backend-dev-2.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Outbox } from "../../src/outbox";
import { randomUuid } from "../../src/uuid";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
afterEach(() => { vi.unstubAllGlobals(); });

describe("a message can be sent where crypto.randomUUID doesn't exist", () => {
  it("randomUuid falls back to getRandomValues and gives a valid v4 id, different each time", () => {
    const c = { getRandomValues: <T extends ArrayBufferView>(a: T) => globalThis.crypto.getRandomValues(a) };
    const a = randomUuid(c), b = randomUuid(c);
    expect(a).toMatch(V4); expect(b).toMatch(V4); expect(a).not.toBe(b);
  });
  it("uses randomUUID when there is one", () => {
    expect(randomUuid({ randomUUID: () => "fixed", getRandomValues: () => { throw new Error("unused"); } })).toBe("fixed");
  });
  it("Outbox.add works with an insecure-context crypto (no randomUUID) and sends a valid clientMessageId", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a) });
    expect((globalThis.crypto as { randomUUID?: unknown }).randomUUID).toBeUndefined();
    const o = new Outbox();
    const id = o.add("r", "hi");
    expect(o.pending("r")[0]!.clientMessageId).toMatch(V4);
    expect(id).toBeTruthy();
  });
});
