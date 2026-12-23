import { describe, expect, it } from "vitest";
import { cloudLine, maskAccount, parseAccount, unusualDeviceText } from "../../src/account";

describe("D94 account lines (owner and email shown to the owner only)", () => {
  it("a member never gets the owner or cloud fields, even if the server sends them", () => {
    const a = parseAccount({ me: { email: "m@example.test", role: "member" }, owner: { email: "o@example.test" }, cloud: { name: "x.user.orcie.automapal.com", email: "o@example.test", linked: true, nameState: "active" } });
    expect(a).toEqual({ me: { email: "m@example.test", role: "member" } });
    expect(JSON.stringify(a)).not.toContain("o@example.test");
  });
  it("the owner gets all three", () => {
    const a = parseAccount({ me: { email: "o@example.test", role: "owner" }, owner: { email: "o@example.test" }, cloud: { name: "x.user.orcie.automapal.com", email: "o@example.test", linked: true, nameState: "active" } });
    expect(a.owner).toEqual({ email: "o@example.test" });
    // D99 (lead): the Google account is masked everywhere in Settings.
    expect(cloudLine(a.cloud)).toBe("Connected as x.user.orcie.automapal.com with o\u2022\u2022\u2022@example.test");
  });
  it("cloud line: not connected, name without email, and never null or undefined", () => {
    expect(cloudLine({ name: null, email: null })).toBe("Not connected to Automapal cloud yet.");
    expect(cloudLine({ name: "x.user.orcie.automapal.com", email: null, nameState: "active" })).toBe("Connected as x.user.orcie.automapal.com");
    expect(cloudLine(undefined)).toBeUndefined();
    expect(cloudLine(parseAccount({ me: { email: "o@e.t", role: "owner" }, cloud: {} }).cloud)).toBe("Not connected to Automapal cloud yet.");
  });
  it("D99: the address whenever the server sends one (the old name during a pending or refused rename); a linked Orcie without one says so", () => {
    const name = "x.user.orcie.automapal.com";
    for (const nameState of [undefined, "active", "pending", "refused"] as const) expect(cloudLine({ name, email: "ann@example.com", linked: true, ...(nameState ? { nameState } : {}) })).toBe(`Connected as ${name} with a\u2022\u2022\u2022@example.com`);
    // No name sent (none yet, or after name_lost): no address.
    for (const nameState of ["pending", "refused"] as const) expect(cloudLine({ name: null, email: null, linked: true, account: "ann@example.com", nameState })).toBe("Linked to a\u2022\u2022\u2022@example.com. No public address yet.");
    // The account is masked, never shown whole.
    expect(cloudLine({ name: null, email: null, linked: true, account: "ann@example.com" })).not.toContain("ann@");
    expect(cloudLine({ name: null, email: null, linked: true })).toBe("Linked to the Automapal cloud. No public address yet.");
    const a = parseAccount({ me: { email: "o@e.t", role: "owner" }, cloud: { name, email: "o@e.t", linked: true, account: "o@e.t", nameState: "active" } }).cloud;
    expect(a).toEqual({ name, email: "o@e.t", linked: true, account: "o@e.t", nameState: "active" });
    const bad = parseAccount({ me: { email: "o@e.t", role: "owner" }, cloud: { name, email: null, linked: "yes", account: "<b>", nameState: "live" } }).cloud;
    expect(bad).toEqual({ name, email: null });
    expect(cloudLine(bad)).toBe(`Connected as ${name}`);
  });
  it("D99: the linked account is masked to its first letter and domain", () => {
    expect(maskAccount("ann@example.com")).toBe("a\u2022\u2022\u2022@example.com");
    expect(maskAccount("nope")).toBe("\u2022\u2022\u2022");
  });
  it("drops malformed values and hidden characters", () => {
    expect(parseAccount({ me: { email: "nope", role: "owner" } })).toEqual({});
    expect(parseAccount({ me: { email: "a@b.c", role: "admin" } })).toEqual({});
    expect(parseAccount({ me: { email: "a\u200b@b.c", role: "viewer" } }).me?.email).toBe("a@b.c");
    expect(parseAccount(null)).toEqual({});
  });
});

describe("D94 access.unusual_device: the nine approved sentences", () => {
  const d = "Chrome on Android";
  it("matches each approved sentence word for word", () => {
    expect(unusualDeviceText({ action: "room_granted", room: "Ops", person: "Ada", device: d })).toBe("Access to Ops was given to Ada from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "can_send_granted", room: "Ops", person: "Ada", device: d })).toBe("Ada was allowed to post in Ops from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "person_approved", person: "Ada", device: d })).toBe("Ada was approved from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "invite_created", device: d })).toBe("An invite was created from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "pairing_approved", device: d })).toBe("A pairing was approved from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "vault_used", device: d })).toBe("The vault was opened from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "room_shared", room: "Ops", device: d })).toBe("Ops was made shareable from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "peer_added", room: "Ops", device: d })).toBe("Ops was shared with another Orcie from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "room_trusted", room: "Ops", device: d })).toBe("Trust was turned on for Ops from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "something_new", device: d })).toBe("Something sensitive was done from a new device (Chrome on Android).");
  });
  it("D99: the two lead-approved sentences, the name from the notice's own field", () => {
    expect(unusualDeviceText({ action: "name_claimed", name: "ann", device: d })).toBe("The name ann was claimed from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "name_claimed", device: d })).toBe("Something sensitive was done from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "name_claimed", room: "ann", device: d })).toBe("Something sensitive was done from a new device (Chrome on Android).");
    expect(unusualDeviceText({ action: "cloud_unlinked", device: d })).toBe("This Orcie was unlinked from its Automapal account from a new device (Chrome on Android).");
  });
  it("a missing room or person uses the fallback, never a blank or a raw value", () => {
    for (const action of ["room_granted", "can_send_granted", "person_approved", "room_shared", "peer_added", "room_trusted"]) {
      const t = unusualDeviceText({ action, device: d });
      expect(t).toBe("Something sensitive was done from a new device (Chrome on Android).");
      expect(t).not.toMatch(/undefined|null|_/);
    }
  });
});
