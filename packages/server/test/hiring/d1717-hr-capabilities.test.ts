// #1717: HR's frame carries "What Orcie can do now", generated from docs/guide at build time, after the platform rules; worker
// frames don't. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { EMPTY_PROFILE, normalFrame, platformRules, roleFrame } from "../../src/domain/profile.js";
import { CAPABILITIES_SECTION } from "../../src/domain/capabilities.generated.js";

const items = CAPABILITIES_SECTION.split("\n").filter((l) => l.startsWith("- "));

describe("#1717 the capabilities section in the frame", () => {
  it("is in HR's frame right after the platform rules, and in no worker's frame", () => {
    const profile = { ...EMPTY_PROFILE, role: "Writer" };
    const hr = normalFrame("HR", "hr", profile, undefined, ["a note"]);
    const worker = normalFrame("Pia", "worker", profile, undefined, ["a note"]);
    expect(hr).toContain(`${platformRules("HR")}\n\n${CAPABILITIES_SECTION}\n\na note`);
    expect(worker).not.toContain("What Orcie can do now");
    expect(worker).toBe(normalFrame("Pia", "worker", profile, undefined, ["a note"]));
    expect(roleFrame("worker")).toBe("");
  });
  // #1717 gap 7 [automapal-orcie-fe-2]: a design doc with an hr-capability line is listed too, citing docs/design.
  it("has one item per guide doc (and per design doc with a line), each with what it does and what turns it on, under 1.5k tokens", () => {
    expect(CAPABILITIES_SECTION.startsWith("What Orcie can do now")).toBe(true);
    expect(items.length).toBeGreaterThanOrEqual(5);
    for (const l of items) expect(l).toMatch(/^- .+\. Turn on: .+\. \(docs\/(guide|design)\/[a-z0-9-]+\.md\)$/);
    expect(CAPABILITIES_SECTION.length / 3).toBeLessThan(1500);
  });
});

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

describe("#1717 HR answers from the list (fake provider)", () => {
  it("asked which features a new agent can use, HR's turn has the list in its frame and names them; a worker's turn has none", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1717-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-1717k-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
    const owner = await ownerSession(srv.url, dir, false);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    type Turn = { agentId: string; system: string; prompt: string };
    const turns = async () => ((await (await ctl("GET", "/api/test/turns")).json()) as { turns: Turn[] }).turns;

    // The scripted model answers from what its frame gives it, as a real one would.
    const answer = `A new agent can use: ${items.map((l) => l.slice(2, l.indexOf(". Turn on:"))).join("; ")}.`;
    expect((await ctl("POST", "/api/test/script", { replies: [{ text: answer }] })).status).toBe(200);
    expect((await call("POST", "/api/conversations/dm-hr/messages", { text: "which features can a new agent use?", clientMessageId: "q1" })).status).toBeLessThan(300);
    await srv.idle();
    const hrTurn = (await turns()).filter((t) => t.agentId === "hr").at(-1)!;
    expect(hrTurn.prompt).toContain("which features can a new agent use?");
    expect(hrTurn.system).toContain(CAPABILITIES_SECTION);
    for (const l of items) expect(hrTurn.system).toContain(l);
    const msgs = ((await (await call("GET", "/api/conversations/dm-hr/messages")).json()) as { messages: Array<{ text: string }> }).messages;
    const reply = msgs.at(-1)!.text;
    for (const l of items) expect(reply).toContain(l.slice(2, l.indexOf(". Turn on:")));

    const r = await call("POST", "/api/agents", { name: "Pia", providerId: "fake" });
    expect(r.status).toBe(201);
    const pia = (await r.json()) as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${pia.dmId}/messages`, { text: "which features can a new agent use?", clientMessageId: "q2" })).status).toBeLessThan(300);
    await srv.idle();
    const worker = (await turns()).filter((t) => t.agentId === pia.id).at(-1)!;
    expect(worker.system).not.toBe("");
    expect(worker.system).not.toContain("What Orcie can do now");
  });
});
