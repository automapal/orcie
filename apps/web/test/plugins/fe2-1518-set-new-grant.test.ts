// #1518 Q94 [automapal-orcie-fe-2]: the update card's host → slot rule (pluginGrants.setNewGrant), as pure state.
import { describe, expect, it } from "vitest";
import { netKey, secretKey, setNewGrant, type GrantState } from "../../src/pluginGrants";

const keys = [netKey("push.acme.example"), secretKey("ACME_PUSH"), secretKey("ACME_SIGNING")];
const slots = [
  { name: "ACME_KEY", hosts: ["api.acme.example"] },
  { name: "ACME_PUSH", hosts: ["push.acme.example", "api.acme.example"] },
  { name: "ACME_SIGNING", hosts: [] },
];
const all = (): GrantState => ({ on: new Set(keys), autoOff: new Map() });

describe("#1518 setNewGrant", () => {
  it("unticking a new host unticks the new slots that send to it and says which host", () => {
    const s = setNewGrant(keys, slots, all(), netKey("push.acme.example"), false);
    expect([...s.on]).toEqual([secretKey("ACME_SIGNING")]);
    expect(s.autoOff.get(secretKey("ACME_PUSH"))).toBe("push.acme.example");
    expect(s.autoOff.has(secretKey("ACME_KEY"))).toBe(false);
  });

  it("ticking the slot again ticks its new host (not an approved one) and drops the note", () => {
    let s = setNewGrant(keys, slots, all(), netKey("push.acme.example"), false);
    s = setNewGrant(keys, slots, s, secretKey("ACME_PUSH"), true);
    expect(new Set(s.on)).toEqual(new Set(keys));
    expect(s.on.has(netKey("api.acme.example"))).toBe(false);
    expect(s.autoOff.size).toBe(0);
  });

  it("ignores a key the update does not ask for", () => {
    const s = all();
    expect(setNewGrant(keys, slots, s, netKey("api.acme.example"), false)).toBe(s);
  });
});
