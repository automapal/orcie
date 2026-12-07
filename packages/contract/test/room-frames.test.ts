import { describe, expect, it } from "vitest";
import { isRoomFrameType, parseRoomFrame, ROOM_FRAME_TYPES, ROOM_LIMITS } from "../src/room-frames.js";

const base = { seq: 3, ts: 1_700_000_000_000 };
const good: Record<string, Record<string, unknown>> = {
  "room.invite": { t: "room.invite", ...base, roomId: "room_ab12", roomName: "Launch plan", agentId: "agent_x", delivery: "all", orgs: ["Acme", "Beta Co"] },
  "room.invite.answer": { t: "room.invite.answer", ...base, roomId: "room_ab12", agentId: "agent_x", accept: true },
  "room.msg": { t: "room.msg", ...base, roomId: "room_ab12", roomSeq: 7, sender: { org: "Acme", displayName: "Dana", kind: "person" }, text: "hello\nthere", wake: true },
  "room.reply": { t: "room.reply", ...base, roomId: "room_ab12", agentId: "agent_x", text: "ok", inReplyTo: 7 },
  "room.ack": { t: "room.ack", ...base, roomId: "room_ab12", upTo: 7 },
  "room.orgs": { t: "room.orgs", ...base, roomId: "room_ab12", orgs: ["Acme"] },
  "room.leave": { t: "room.leave", ...base, roomId: "room_ab12", agentId: "agent_x" },
};

describe("room frames (C4)", () => {
  it("accepts exactly the seven frames of the design, each returned unchanged", () => {
    expect(Object.keys(good).sort()).toEqual([...ROOM_FRAME_TYPES].sort());
    for (const [t, f] of Object.entries(good)) expect(parseRoomFrame(f), t).toEqual(f);
    expect(parseRoomFrame({ ...good["room.msg"], parentSeq: 2 })).toMatchObject({ parentSeq: 2 });
    expect(parseRoomFrame({ ...good["room.reply"], parentSeq: 2 })).toMatchObject({ parentSeq: 2 });
    expect(isRoomFrameType("room.msg")).toBe(true);
    expect(isRoomFrameType("ping")).toBe(false);
  });

  it("refuses an unknown type, a missing or extra field, and a wrong type for any field", () => {
    expect(parseRoomFrame({ ...good["room.ack"], t: "room.nope" })).toBeUndefined();
    expect(parseRoomFrame(null)).toBeUndefined();
    expect(parseRoomFrame([good["room.ack"]])).toBeUndefined();
    for (const [t, f] of Object.entries(good)) {
      for (const k of Object.keys(f)) {
        if (k === "t") continue;
        const { [k]: _gone, ...without } = f;
        expect(parseRoomFrame(without), `${t} without ${k}`).toBeUndefined();
        expect(parseRoomFrame({ ...f, [k]: { x: 1 } }), `${t} ${k} as object`).toBeUndefined();
      }
      expect(parseRoomFrame({ ...f, extra: 1 }), `${t} extra`).toBeUndefined();
      expect(parseRoomFrame({ ...f, __proto__x: 1 }), `${t} extra 2`).toBeUndefined();
    }
    expect(parseRoomFrame({ ...good["room.msg"], sender: { ...(good["room.msg"]!["sender"] as object), extra: 1 } })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], sender: { org: "Acme", displayName: "Dana", kind: "owner" } })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.invite"], delivery: "everything" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.invite.answer"], accept: "yes" })).toBeUndefined();
  });

  it("checks seq, ts, ids, counters and the org list", () => {
    expect(parseRoomFrame({ ...good["room.ack"], seq: 0 })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.ack"], seq: 1.5 })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.ack"], ts: "now" })).toBeUndefined();
    for (const bad of ["", "has space", "a/b", "../x", "x".repeat(ROOM_LIMITS.idMax + 1), "é"]) expect(parseRoomFrame({ ...good["room.ack"], roomId: bad }), bad).toBeUndefined();
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "7"]) expect(parseRoomFrame({ ...good["room.ack"], upTo: bad }), String(bad)).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], parentSeq: 0 })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Acme", "Acme"] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: Array.from({ length: ROOM_LIMITS.orgsMax + 1 }, (_, i) => `Org ${i}`) })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: Array.from({ length: ROOM_LIMITS.orgsMax }, (_, i) => `Org ${i}`) })).toBeDefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [""] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [" Acme"] })).toBeUndefined();
  });

  it("refuses control characters, bidi overrides and over-long names and text; text may hold newlines", () => {
    expect(parseRoomFrame({ ...good["room.msg"], text: "a\u0000b" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], text: "a\u001bb" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], text: "a\u202eb" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], text: "" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], text: "x".repeat(ROOM_LIMITS.textMax) })).toBeDefined();
    expect(parseRoomFrame({ ...good["room.msg"], text: "x".repeat(ROOM_LIMITS.textMax + 1) })).toBeUndefined();
    const sender = (s: Record<string, unknown>) => ({ ...good["room.msg"], sender: { org: "Acme", displayName: "Dana", kind: "person", ...s } });
    expect(parseRoomFrame(sender({ displayName: "Da\nna" }))).toBeUndefined();
    expect(parseRoomFrame(sender({ displayName: "Dana\u202e" }))).toBeUndefined();
    expect(parseRoomFrame(sender({ displayName: "x".repeat(ROOM_LIMITS.labelMax + 1) }))).toBeUndefined();
    expect(parseRoomFrame(sender({ org: "" }))).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.invite"], roomName: "Tab\there" })).toBeUndefined();
  });

  it("the largest valid frame still fits in 32 KiB, so the size check is a backstop for the transport's own limit", () => {
    expect(ROOM_LIMITS.frameMaxBytes).toBe(32 * 1024);
    const orgs = Array.from({ length: ROOM_LIMITS.orgsMax }, (_, i) => `${"é".repeat(58)}${String(i).padStart(2, "0")}`);
    const widest: Array<Record<string, unknown>> = [
      { ...good["room.msg"], text: "€".repeat(ROOM_LIMITS.textMax), sender: { org: "é".repeat(ROOM_LIMITS.labelMax), displayName: "é".repeat(ROOM_LIMITS.labelMax), kind: "agent" } },
      { ...good["room.invite"], orgs, roomName: "é".repeat(ROOM_LIMITS.nameMax) },
      { ...good["room.reply"], text: "€".repeat(ROOM_LIMITS.textMax), parentSeq: 9 },
    ];
    for (const f of widest) {
      expect(new TextEncoder().encode(JSON.stringify(f)).length, String(f["t"])).toBeLessThan(ROOM_LIMITS.frameMaxBytes);
      expect(parseRoomFrame(f), String(f["t"])).toBeDefined();
    }
    // Anything bigger has to come from a field the frame does not have.
    expect(parseRoomFrame({ ...good["room.msg"], junk: "x".repeat(ROOM_LIMITS.frameMaxBytes) })).toBeUndefined();
  });
});
