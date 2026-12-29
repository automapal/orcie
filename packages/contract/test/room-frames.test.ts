import { describe, expect, it } from "vitest";
import { isRoomFrameType, parseRoomFrame, ROOM_FRAME_TYPES, ROOM_LIMITS } from "../src/room-frames.js";
import { EXTERNAL_LIMITS } from "../src/external.js";

const base = { seq: 3, ts: 1_700_000_000_000 };
const good: Record<string, Record<string, unknown>> = {
  "room.invite": { t: "room.invite", ...base, roomId: "room_ab12", roomName: "Launch plan", orgs: ["Acme", "Beta Co"] },
  "room.apply": { t: "room.apply", ...base, roomId: "room_ab12" },
  "room.answer": { t: "room.answer", ...base, roomId: "room_ab12", accept: true },
  "room.agents": { t: "room.agents", ...base, roomId: "room_ab12", add: [{ agentId: "agent_x", displayName: "Scout" }], remove: ["agent_y"] },
  "room.msg": { t: "room.msg", ...base, roomId: "room_ab12", roomSeq: 7, sender: { org: "Acme", displayName: "Dana", kind: "person" }, text: "hello\nthere", wake: ["agent_x"] },
  "room.reply": { t: "room.reply", ...base, roomId: "room_ab12", agentId: "agent_x", text: "ok", inReplyTo: 7 },
  "room.post": { t: "room.post", ...base, roomId: "room_ab12", postId: "p_1", text: "from the guest owner" },
  "room.post_result": { t: "room.post_result", ...base, roomId: "room_ab12", postId: "p_1", result: "accepted" },
  "room.ack": { t: "room.ack", ...base, roomId: "room_ab12", upTo: 7 },
  "room.slow": { t: "room.slow", ...base, roomId: "room_ab12" },
  "room.orgs": { t: "room.orgs", ...base, roomId: "room_ab12", orgs: ["Acme"] },
  "room.roster": { t: "room.roster", ...base, roomId: "room_ab12", roster: [{ org: "Acme", kind: "person", name: "Dana" }, { org: "Acme", kind: "agent", name: "Scout" }] },
  "room.leave": { t: "room.leave", ...base, roomId: "room_ab12", agentId: "agent_x" },
  "room.activity": { t: "room.activity", ...base, roomId: "room_ab12", agentId: "agent_x", state: "working", tool: "shell_exec" },
  "room.file_get": { t: "room.file_get", ...base, roomId: "room_ab12", fileId: "f_" + "a".repeat(22) },
  "room.file": { t: "room.file", ...base, roomId: "room_ab12", fileId: "f_" + "a".repeat(22), result: "ok", size: 20000, chunks: 2 },
  "room.file_chunk": { t: "room.file_chunk", ...base, roomId: "room_ab12", fileId: "f_" + "a".repeat(22), n: 0, data: "aGVsbG8=" },
};

const optional: Record<string, string[]> = { "room.agents": ["add", "remove"], "room.leave": ["agentId"], "room.activity": ["tool", "displayName"] };

describe("room frames (C4)", () => {
  it("accepts exactly the frames of the design, each returned unchanged", () => {
    expect(Object.keys(good).sort()).toEqual([...ROOM_FRAME_TYPES].sort());
    for (const [t, f] of Object.entries(good)) expect(parseRoomFrame(f), t).toEqual(f);
    expect(parseRoomFrame({ ...good["room.msg"], parentSeq: 2 })).toMatchObject({ parentSeq: 2 });
    expect(parseRoomFrame({ ...good["room.reply"], parentSeq: 2 })).toMatchObject({ parentSeq: 2 });
    expect(parseRoomFrame({ ...good["room.post"], parentSeq: 2 })).toMatchObject({ parentSeq: 2 });
    expect(parseRoomFrame({ ...good["room.post"], text: "" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.post"], text: "x\u202e" })).toBeUndefined();
    for (const result of ["room_post_rate", "not_shared"]) expect(parseRoomFrame({ ...good["room.post_result"], result })).toMatchObject({ result });
    expect(parseRoomFrame({ ...good["room.post_result"], result: "delivered" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.post"], name: "Dana Lee" })).toMatchObject({ name: "Dana Lee" });
    for (const name of ["", " Dana", "D\u200bana", "x".repeat(61)]) expect(parseRoomFrame({ ...good["room.post"], name }), JSON.stringify(name)).toBeUndefined();
    expect(isRoomFrameType("room.msg")).toBe(true);
    expect(isRoomFrameType("ping")).toBe(false);
  });

  it("room.apply and room.answer: exact keys, a plain id, a real boolean", () => {
    expect(parseRoomFrame({ ...good["room.answer"], accept: false })).toMatchObject({ accept: false });
    for (const accept of ["true", 1, null, undefined]) expect(parseRoomFrame({ ...good["room.answer"], accept }), String(accept)).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.apply"], accept: true })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.apply"], roomId: "a b" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.answer"], roomId: undefined })).toBeUndefined();
    const { accept: _a, ...noAccept } = good["room.answer"]!;
    expect(parseRoomFrame(noAccept)).toBeUndefined();
  });
  // byo-agents §9.6 [automapal-orcie-be-2]: the host's answer to one bring-your-own agent's ask names that agent.
  it("room.answer may name one agent with a plain id", () => {
    expect(parseRoomFrame({ ...good["room.answer"], agentId: "agent_x1" })).toMatchObject({ agentId: "agent_x1", accept: true });
    for (const agentId of ["a b", "", 5, null, "x".repeat(200)]) expect(parseRoomFrame({ ...good["room.answer"], agentId }), String(agentId)).toBeUndefined();
  });

  it("refuses an unknown type, a missing or extra field, and a wrong type for any field", () => {
    expect(parseRoomFrame({ ...good["room.ack"], t: "room.nope" })).toBeUndefined();
    expect(parseRoomFrame(null)).toBeUndefined();
    expect(parseRoomFrame([good["room.ack"]])).toBeUndefined();
    for (const [t, f] of Object.entries(good)) {
      for (const k of Object.keys(f)) {
        if (k === "t") continue;
        const { [k]: _gone, ...without } = f;
        if (!(optional[t] ?? []).includes(k)) expect(parseRoomFrame(without), `${t} without ${k}`).toBeUndefined();
        expect(parseRoomFrame({ ...f, [k]: { x: 1 } }), `${t} ${k} as object`).toBeUndefined();
      }
      expect(parseRoomFrame({ ...f, extra: 1 }), `${t} extra`).toBeUndefined();
      expect(parseRoomFrame({ ...f, __proto__x: 1 }), `${t} extra 2`).toBeUndefined();
    }
    expect(parseRoomFrame({ ...good["room.msg"], sender: { ...(good["room.msg"]!["sender"] as object), extra: 1 } })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], sender: { org: "Acme", displayName: "Dana", kind: "owner" } })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.invite"], agentId: "agent_x" })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], wake: true })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], wake: ["a", "a"] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], wake: Array.from({ length: 11 }, (_, i) => `a${i}`) })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.msg"], wake: [] })).toBeDefined();
    const { agentId: _a, ...leaveAll } = good["room.leave"]!;
    expect(parseRoomFrame(leaveAll)).toEqual(leaveAll);
    expect(parseRoomFrame({ ...leaveAll, agentId: "bad id" })).toBeUndefined();
    const { add: _ad, remove: _rm, ...none } = good["room.agents"]!;
    expect(parseRoomFrame(none)).toBeUndefined();
    expect(parseRoomFrame({ ...none, add: [] })).toBeUndefined();
    expect(parseRoomFrame({ ...none, add: [{ agentId: "x", displayName: "A", extra: 1 }] })).toBeUndefined();
    expect(parseRoomFrame({ ...none, add: [{ agentId: "x", displayName: "A" }, { agentId: "x", displayName: "B" }] })).toBeUndefined();
    expect(parseRoomFrame({ ...none, remove: ["x"] })).toBeDefined();
    expect(parseRoomFrame({ ...none, remove: ["x", "x"] })).toBeUndefined();
  });

  it("C4 test 12: one room.agents frame adds or removes at most agentsPerFrame agents [automapal-orcie-be-2]", () => {
    const { add: _ad, remove: _rm, ...none } = good["room.agents"]!;
    const ids = (k: number) => Array.from({ length: k }, (_, i) => `agent_${i}`);
    const max = ROOM_LIMITS.agentsPerFrame;
    expect(parseRoomFrame({ ...none, add: ids(max).map((agentId) => ({ agentId, displayName: "A" })) })).toBeDefined();
    expect(parseRoomFrame({ ...none, add: ids(max + 1).map((agentId) => ({ agentId, displayName: "A" })) })).toBeUndefined();
    expect(parseRoomFrame({ ...none, remove: ids(max) })).toBeDefined();
    expect(parseRoomFrame({ ...none, remove: ids(max + 1) })).toBeUndefined();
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
    // #357: roster entries are strict labels and bounded (orgsMax orgs; one person plus agentsPerFrame agents per org).
    const roster = (entries: unknown[]) => ({ ...good["room.roster"], roster: entries });
    expect(parseRoomFrame(roster([]))).toBeDefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "person", name: "Dana", extra: 1 }]))).toBeUndefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "owner", name: "Dana" }]))).toBeUndefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "person", name: "Dana", x: 1 }]))).toBeUndefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "agent", name: " D" }]))).toBeUndefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "person", name: "Dana" }, { org: "Acme", kind: "person", name: "Ben" }]))).toBeUndefined();
    expect(parseRoomFrame(roster(Array.from({ length: ROOM_LIMITS.agentsPerFrame }, (_, i) => ({ org: "Acme", kind: "agent", name: `A${i}` }))))).toBeDefined();
    expect(parseRoomFrame(roster(Array.from({ length: ROOM_LIMITS.agentsPerFrame + 1 }, (_, i) => ({ org: "Acme", kind: "agent", name: `A${i}` }))))).toBeUndefined();
    expect(parseRoomFrame(roster([{ org: "Acme", kind: "person", name: "Dana" }, ...Array.from({ length: ROOM_LIMITS.agentsPerFrame }, (_, i) => ({ org: "Acme", kind: "agent", name: `A${i}` }))]))).toBeDefined();
    expect(parseRoomFrame(roster(Array.from({ length: ROOM_LIMITS.orgsMax + 1 }, (_, i) => ({ org: `Org ${i}`, kind: "person", name: "Dana" }))))).toBeUndefined();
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

describe("invisible and look-alike characters (QA on 422cf43)", () => {
  const ch = (...cp: number[]) => String.fromCodePoint(...cp);
  const msg = (over: Record<string, unknown>) => ({ ...good["room.msg"], ...over });
  const withSender = (s: Record<string, unknown>) => msg({ sender: { org: "Acme", displayName: "Dana", kind: "person", ...s } });
  const invisible: Array<[string, string]> = [
    ["U+200E", ch(0x200e)], ["U+200F", ch(0x200f)], ["U+061C", ch(0x61c)], ["U+200B", ch(0x200b)], ["U+200D", ch(0x200d)],
    ["U+FEFF", ch(0xfeff)], ["U+2028", ch(0x2028)], ["U+2029", ch(0x2029)], ["U+E0041", ch(0xe0041)], ["U+00AD", ch(0xad)],
  ];

  it("no label field takes any invisible, format, separator or control character", () => {
    for (const [name, c] of invisible) {
      expect(parseRoomFrame(withSender({ org: `Ac${c}me` })), `org ${name}`).toBeUndefined();
      expect(parseRoomFrame(withSender({ displayName: `Da${c}na` })), `displayName ${name}`).toBeUndefined();
      expect(parseRoomFrame({ ...good["room.invite"], roomName: `Launch${c}plan` }), `roomName ${name}`).toBeUndefined();
      expect(parseRoomFrame({ ...good["room.orgs"], orgs: [`Ac${c}me`] }), `orgs ${name}`).toBeUndefined();
    }
  });

  it("labels must already be NFC, and two orgs that look alike count as one", () => {
    const composed = "Caf" + ch(0xe9), decomposed = "Cafe" + ch(0x301);
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [composed] })).toBeDefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [decomposed] })).toBeUndefined();
    expect(parseRoomFrame(withSender({ org: decomposed }))).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Acme", "ACME"] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [composed, "caf" + ch(0xc9).toLowerCase()] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Acme", "Acme Inc"] })).toBeDefined();
  });

  it("text keeps the direction marks and the joiner, and refuses separators, the BOM, tag characters and bidi controls", () => {
    for (const [name, c] of invisible.filter(([n]) => ["U+200E", "U+200F", "U+200D", "U+061C"].includes(n))) expect(parseRoomFrame(msg({ text: `a${c}b` })), `text ${name}`).toBeDefined();
    expect(parseRoomFrame(msg({ text: "family " + ch(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467) }))).toBeDefined();
    for (const [name, c] of invisible.filter(([n]) => ["U+FEFF", "U+2028", "U+2029", "U+E0041"].includes(n))) expect(parseRoomFrame(msg({ text: `a${c}b` })), `text ${name}`).toBeUndefined();
    for (const cp of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) expect(parseRoomFrame(msg({ text: `a${ch(cp)}b` })), cp.toString(16)).toBeUndefined();
  });
});

describe("blank-looking and mark-only labels (QA follow-ups on cc1273c)", () => {
  const ch = (...cp: number[]) => String.fromCodePoint(...cp);
  it("refuses the Hangul fillers anywhere in a label, and a label that starts with a combining mark", () => {
    for (const cp of [0x3164, 0x115f, 0x1160, 0xffa0]) {
      expect(parseRoomFrame({ ...good["room.orgs"], orgs: [ch(cp)] }), cp.toString(16)).toBeUndefined();
      expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Ac" + ch(cp) + "me"] }), cp.toString(16)).toBeUndefined();
      expect(parseRoomFrame({ ...good["room.invite"], roomName: ch(cp) }), cp.toString(16)).toBeUndefined();
      expect(parseRoomFrame({ ...good["room.msg"], sender: { org: "Acme", displayName: ch(cp), kind: "person" } }), cp.toString(16)).toBeUndefined();
    }
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [ch(0x301)] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: [ch(0x301) + "Acme"] })).toBeUndefined();
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Cafe" + ch(0x301).normalize("NFC")] })).toBeUndefined(); // not NFC either
    expect(parseRoomFrame({ ...good["room.orgs"], orgs: ["Caf" + ch(0xe9)] })).toBeDefined(); // a mark after a letter, composed, is fine
    expect(parseRoomFrame({ ...good["room.msg"], text: ch(0x3164) + " hi" })).toBeDefined(); // text is not a label
  });
});

describe("room.activity (C4 #359 live status)", () => {
  const act = (o: Record<string, unknown>) => parseRoomFrame({ ...good["room.activity"], ...o });
  it("takes the three states, with a tool label only while working or browsing", () => {
    for (const state of ["working", "browsing", "idle"]) expect(act({ state, ...(state === "idle" ? { tool: undefined } : { tool: "web_search" }) }), state).toBeDefined();
    expect(act({ state: "idle", tool: "shell_exec" })).toBeUndefined(); // no tool with idle
    const { tool: _t, ...noTool } = good["room.activity"]!;
    expect(parseRoomFrame(noTool)).toBeDefined(); // tool is optional while working
    expect(act({ tool: null })).toBeUndefined();
    expect(act({ state: "thinking" })).toBeUndefined();
    expect(act({ state: 1 })).toBeUndefined();
    expect(act({ roomId: "bad room" })).toBeUndefined();
    expect(act({ agentId: "a/b" })).toBeUndefined();
  });
  it("refuses arguments, message text and anything but a tool label", () => {
    for (const tool of ["", "a b", "rm -rf /", '{"command":"ls"}', "café", "x".repeat(ROOM_LIMITS.activityToolMax + 1), "a\nb", "a/b", "a:b"]) expect(act({ tool }), JSON.stringify(tool)).toBeUndefined();
    for (const tool of ["shell_exec", "web.search", "mcp__orcie__exec", "x".repeat(ROOM_LIMITS.activityToolMax), "A-1_2.3"]) expect(act({ tool }), tool).toBeDefined();
    expect(act({ summary: "ls -la" })).toBeUndefined(); // extra field
    expect(act({ text: "hello" })).toBeUndefined();
    expect(parseRoomFrame({ ...act({}), t: "room.activity", args: {} })).toBeUndefined();
  });
  it("carries the agent's display name as a plain label, so the guest can name a host agent it only knows by id", () => {
    expect(act({ displayName: "Scout" })).toMatchObject({ displayName: "Scout" });
    expect(act({ displayName: "Zoë" })).toMatchObject({ displayName: "Zoë" });
    for (const displayName of ["", " Scout", "Sc\u200bout", "Sco\nut", "x".repeat(ROOM_LIMITS.labelMax + 1), 3, null]) {
      expect(act({ displayName }), JSON.stringify(displayName)).toBeUndefined();
    }
  });
});

describe("room files (#484)", () => {
  const ref = { fileId: "f_" + "a".repeat(22), name: "plan.pdf", size: 1234, contentType: "application/pdf" };
  const msg = (files: unknown) => parseRoomFrame({ ...good["room.msg"], files });
  it("carries file metadata on room.msg", () => {
    expect(msg([ref])).toMatchObject({ files: [ref] });
  });
  it("refuses bad file lists", () => {
    const many = Array.from({ length: ROOM_LIMITS.filesPerMsg + 1 }, (_, i) => ({ ...ref, fileId: "f_" + String(i).padStart(22, "a") }));
    for (const f of [[], many, [ref, ref], [{ ...ref, size: ROOM_LIMITS.fileMaxBytes + 1 }], [{ ...ref, contentType: "no" }], [{ ...ref, name: "a\nb" }], "x"]) {
      expect(msg(f), JSON.stringify(f).slice(0, 60)).toBeUndefined();
    }
  });
  it("parses room.file_get", () => {
    expect(parseRoomFrame({ t: "room.file_get", ...base, roomId: "room_ab12", fileId: ref.fileId })).toBeDefined();
    expect(parseRoomFrame({ t: "room.file_get", ...base, roomId: "room_ab12", fileId: "bad id!" })).toBeUndefined();
  });
  it("parses room.file results", () => {
    const f = { t: "room.file", ...base, roomId: "room_ab12", fileId: ref.fileId };
    expect(parseRoomFrame({ ...f, result: "ok", size: 40000, chunks: 3 })).toBeDefined();
    expect(parseRoomFrame({ ...f, result: "ok", size: 40000, chunks: 2 })).toBeUndefined();
    expect(parseRoomFrame({ ...f, result: "not_found" })).toBeDefined();
    expect(parseRoomFrame({ ...f, result: "rate", size: 1 })).toBeUndefined();
    expect(parseRoomFrame({ ...f, result: "bogus" })).toBeUndefined();
  });
  it("parses room.file_chunk", () => {
    const c = { t: "room.file_chunk", ...base, roomId: "room_ab12", fileId: ref.fileId, n: 0 };
    expect(parseRoomFrame({ ...c, data: "aGVsbG8=" })).toBeDefined();
    expect(parseRoomFrame({ ...c, data: "not base64!" })).toBeUndefined();
    expect(parseRoomFrame({ ...c, data: "A".repeat(60000) })).toBeUndefined();
  });

  it("byo-agents §9.6: room.msg carries an optional hop count and room.agents marks external agents [automapal-orcie-be-2]", () => {
    for (const hop of [0, 1, 4, 255]) expect(parseRoomFrame({ ...good["room.msg"], hop }), String(hop)).toMatchObject({ hop });
    for (const hop of [-1, 256, 1.5, "1", null]) expect(parseRoomFrame({ ...good["room.msg"], hop }), String(hop)).toBeUndefined();
    const ext = { ...good["room.agents"], add: [{ agentId: "agent_x", displayName: "Scout", external: true }] };
    expect(parseRoomFrame(ext)).toEqual(ext);
    for (const external of [false, "yes", 1]) expect(parseRoomFrame({ ...good["room.agents"], add: [{ agentId: "agent_x", displayName: "Scout", external }] }), String(external)).toBeUndefined();
    expect(EXTERNAL_LIMITS).toMatchObject({ c4HopMax: 4, c4PairTurns: 6, c4PairWindowMs: 600_000 });
  });
});
