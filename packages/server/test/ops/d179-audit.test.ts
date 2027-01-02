// #179 acceptance audit (Q176, listen-first upgrade): "After `orcie upgrade` the server listens at once and builds the
// version-tagged agent images in the background; agents show "starting: building the agent image" until it's ready, then start."
// One test per criterion:
//   (1) the server listens at once: up starts it and it answers before any image is built;
//   (2) the version-tagged images are built in the background: while the server runs, under the building mark, labelled with this build;
//   (3) agents show "starting: building the agent image" until the image is ready;
//   (4) then they start: a turn held during the build runs once the build is over, with no "could not answer".
// A met criterion is a plain `it`; a gap is `it.fails` with the reason, so it turns red (and must become a plain `it`) once
// the gap is closed. Test only.
// Author: [automapal-orcie-be-4]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildingMark, down, imagesFor, setup, up, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const BUILD = "0.0.38+abc1234";
const OLD = "0.0.37+55f1450";
const T = imagesFor(BUILD);

let root = ""; let dataDir = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "d179-")); dataDir = join(root, ".data"); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A docker-mode machine whose docker keeps image labels. `events` records, in order, the server start, each health answer and each build. */
function machine(labels: Record<string, string>) {
  const logs: string[] = []; const events: string[] = []; const builds: Array<{ tag: string; label: string; serverUp: boolean; marked: boolean }> = [];
  const alive = new Set<number>(); let healthy = false; let spawns = 0;
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v24.22.3",
    buildId: BUILD, log: (l) => { logs.push(l); events.push(`log ${l}`); }, ask: async (_q, f) => f, confirm: async () => false,
    run: async (cmd, args) => {
      if (cmd === "docker" && args[0] === "image" && args[1] === "inspect") { const v = labels[args.at(-1)!]; return { code: v ? 0 : 1, stdout: `${v ?? ""}\n`, stderr: "" }; }
      if (cmd === "docker" && args[0] === "build") {
        const tag = args[args.indexOf("-t") + 1]!, label = args[args.indexOf("--label") + 1]!;
        builds.push({ tag, label, serverUp: healthy, marked: existsSync(join(dataDir, "images-building")) });
        events.push(`build ${tag}`); labels[tag] = label.split("=")[1]!;
      }
      return { code: 0, stdout: "1.0.0\n", stderr: "" };
    },
    portFree: async () => true,
    get: async (u) => {
      if (u.endsWith("/api/health")) { if (healthy) events.push("health 200"); return healthy ? { status: 200, body: { ok: true } } : undefined; }
      return u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.38", build: BUILD } } : undefined;
    },
    post: async () => ({ status: 200, body: {} }),
    spawnServer: () => { spawns++; events.push("spawn"); mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n"); const pid = 5000 + spawns; alive.add(pid); healthy = true; return pid; },
    alive: (pid) => alive.has(pid), signal: (pid, sig) => { if (sig === "SIGTERM" || sig === "SIGKILL") { alive.delete(pid); healthy = false; } },
    sleep: async () => {}, signInClaude: async () => {},
  };
  return { deps, logs, events, builds };
}

/** Set up on this build, then "upgrade": the agent image on disk is from the build before. */
async function upgraded() {
  const first = machine({});
  expect(await setup(first.deps)).toBe(0);
  await down(first.deps);
  return machine({ [T.agent]: OLD, [T.browser]: BUILD, [T.connectors]: BUILD });
}

describe("#179 audit: after an upgrade the server listens first and builds the agent images behind it", () => {
  it("(1) the server listens at once: up starts it and it answers before any image is built", async () => {
    const m = await upgraded();
    expect(await up(m.deps)).toBe(0);
    const firstBuild = m.events.findIndex((e) => e.startsWith("build "));
    expect(firstBuild).toBeGreaterThan(-1); // the upgrade did rebuild something
    expect(m.events.indexOf("spawn")).toBeLessThan(firstBuild);
    expect(m.events.indexOf("health 200")).toBeLessThan(firstBuild);
    expect(m.events.findIndex((e) => e.startsWith("log Running at "))).toBeLessThan(firstBuild); // the address is given before the wait
  });

  it("(2) the version-tagged images are built in the background: with the server up, under the building mark, labelled with this build", async () => {
    const m = await upgraded();
    expect(await up(m.deps)).toBe(0);
    const agent = m.builds.find((b) => b.tag === T.agent);
    expect(agent).toBeDefined();
    expect(T.agent).toContain("0.0.38-abc1234"); // the tag names the version
    expect(m.builds.every((b) => b.serverUp && b.marked)).toBe(true); // the server (which reads the mark) knows a build is running
    expect(m.builds.every((b) => b.label === `com.automapal.orcie.version=${BUILD}`)).toBe(true);
    expect(existsSync(buildingMark(m.deps))).toBe(false); // and it knows when it is over
  });

  // Met (Q191 [automapal-orcie-frontend]): while the mark is there the server reports an agent as "starting" (AgentStatus), and
  // Sidebar/ChatHeader say "Starting: building the agent image"; it goes back to idle once the image is ready (router test below).
  it("(3) agents show \"starting: building the agent image\" until the image is ready", () => {
    const status = /export type AgentStatus = ([^;]*);/.exec(src("../../../contract/src/events.ts"))?.[1] ?? "";
    expect(status).toMatch(/"(starting|building)[a-z_]*"/);
    expect(src("../../../../apps/web/src/i18n/en.json")).toMatch(/"starting: building the agent image"|Starting: building the agent image/);
  });

  describe("(4)", () => {
    let dir = ""; let building = true; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }> = [];
    let store: ReturnType<typeof openSqliteStore>;
    const clock = { now: () => new Date(Date.UTC(2027, 0, 2, 9, 0, 0)) };
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "d179-router-")); building = true;
      store = openSqliteStore(dir, clock, "w");
      const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"), delivery = openSqliteDelivery(dir, "w");
      fake = new FakeProvider();
      const providers = createProviderRegistry(); providers.register(fake);
      const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
      router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {}, imagesBuilding: () => building });
      closers = [memory, sessions, audit, turns, delivery];
    });
    afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

    it("(4) then agents start: a turn held during the build runs once it is over, with no \"could not answer\"", async () => {
      const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      fake.script([{ fail: "transient" }, "here it is"]); // the first turn meets the missing image
      store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hello after the upgrade" });
      router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "hello after the upgrade" });
      await router.idle();
      const texts = () => store.messages(a.dmId, {})!.map((x) => x.text);
      expect(texts().some((t) => /could not answer/.test(t))).toBe(false);
      router.tick(); await router.idle();
      expect(fake.turns).toHaveLength(1); // still building: held
      building = false;
      router.tick(); await router.idle();
      expect(fake.turns).toHaveLength(2);
      expect(fake.turns[1]!.prompt).toContain("hello after the upgrade");
      expect(texts()).toContain("here it is");
    });

    it("(3) while the image builds an agent is \"starting\", and idle (published) once it is ready", async () => {
      const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      const ext = store.createAgent({ name: "Ext", providerId: "external", model: "m" });
      expect(router.status(a.id)).toBe("starting");
      expect(router.status(ext.id)).toBe("idle"); // no container: nothing to build for it
      const events: Array<{ type: string; agentId?: string; status?: string }> = [];
      const off = store.onEvent((_id, json) => events.push(JSON.parse(json)));
      router.tick();
      expect(events.filter((e) => e.type === "agent")).toEqual([]); // nothing changed: nothing published
      building = false;
      router.tick(); await router.idle();
      off();
      expect(router.status(a.id)).toBe("idle");
      expect(events.some((e) => e.type === "agent" && e.agentId === a.id && e.status === "idle")).toBe(true); // the page clears it
      expect(events.some((e) => e.type === "agent" && e.agentId === ext.id)).toBe(false);
    });
  });
});
