// [automapal-orcie-be-2] #680 slice 1: the three server projects of the root vitest.config.mts cover packages/server/test once.
// #680 step 4 [automapal-orcie-fe-2]: server/peers is the test/peers/ folder; the flat test/ splits by content.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GROUP_FOLDERS, SERVER_GROUPS, groupOf, serverTestGroups } from "./test-groups.js";

const serverDir = new URL("../", import.meta.url).pathname;
// Built from pieces so this file's own source doesn't look like a listener test and stays in units.
const START = "start" + "Server";
const CREATE = "create" + "Server(";

describe("server test groups", () => {
  it("puts every test file under test/ in exactly one group, and every group has files", () => {
    const groups = serverTestGroups(serverDir);
    const all = SERVER_GROUPS.flatMap((g) => groups[g]);
    // Recursive: a test in a new folder that no group reads would run in no project of the root config.
    const files = readdirSync(new URL("./", import.meta.url), { recursive: true }).map(String)
      .filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).sort();
    expect([...all].sort()).toEqual(files);
    expect(new Set(all).size).toBe(all.length);
    for (const g of SERVER_GROUPS) expect(groups[g].length, g).toBeGreaterThan(0);
  });

  it("server/peers is the test/peers/ folder, and no c3-*/c4-* file is left in the flat test/", () => {
    const groups = serverTestGroups(serverDir);
    expect(groups.peers.every((f) => f.startsWith("test/peers/"))).toBe(true);
    expect([...groups.listeners, ...groups.units].filter((f) => /^test\/c[34]-/.test(f))).toEqual([]);
  });

  it("each group folder is its own group, and every folder of test/ is a group (#680 step 4, [automapal-orcie-be-4])", () => {
    const groups = serverTestGroups(serverDir);
    for (const g of GROUP_FOLDERS) expect(groups[g].every((f) => f.startsWith(`test/${g}/`)), g).toBe(true);
    const folders = readdirSync(new URL("./", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    expect(folders).toEqual([...GROUP_FOLDERS].sort());
    expect(groups.signin).toContain("test/signin/d109-password.test.ts");
    // Slice 3 [automapal-orcie-be-4]: the moved files are in their folders' groups and no longer in listeners.
    expect(groups.core).toEqual(["test/core/server.e2e.test.ts", "test/core/turn-retry.test.ts"]);
    expect(groups.cloud).toContain("test/cloud/c1-instance.test.ts"); // slice 12 added cloud-* here [automapal-orcie-be]
    expect(groups.external).toHaveLength(5);
    expect(groups.members).toHaveLength(14);
    // Slice 4 [automapal-orcie-be-4]: the flat peer and D116/D88a member files joined peers/ and members/.
    expect(groups.peers).toEqual(expect.arrayContaining(["test/peers/peers.test.ts", "test/peers/peers-relay.test.ts", "test/peers/peer-registry.test.ts", "test/peers/peers-store-clock.test.ts"]));
    expect(groups.members).toEqual(expect.arrayContaining(["test/members/d116-member-dm.test.ts", "test/members/d88a-member-reach.test.ts"]));
    expect(groups.listeners.some((f) => /^test\/(peers?[-.]|peer-|d116-|d88a-)/.test(f))).toBe(false);
    expect(groups.listeners.some((f) => /^test\/(server\.e2e|c1-instance|turn-retry|external-|members?-)/.test(f))).toBe(false);
    // Slice 4 [automapal-orcie-be]: the room-* files are in test/rooms/ and nowhere in the flat test/.
    expect(groups.rooms).toHaveLength(9);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/room-/.test(f))).toBe(false);
    // Slice 5 [automapal-orcie-be]: browser-* and vault-* are in test/browser/ and nowhere in the flat test/.
    expect(groups.browser.filter((f) => /^test\/browser\/browser-/.test(f))).toHaveLength(16);
    expect(groups.browser.filter((f) => /^test\/browser\/vault-/.test(f))).toHaveLength(6);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(browser|vault)-/.test(f))).toBe(false);
    // Slice 6 [automapal-orcie-be]: the 12 win-* files are in test/win/ and nowhere in the flat test/.
    expect(groups.win.filter((f) => /^test\/win\/win-/.test(f))).toHaveLength(12);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/win-/.test(f))).toBe(false);
    // Slice 7 [automapal-orcie-be]: the 10 agent-* files are in test/agent/ and nowhere in the flat test/.
    expect(groups.agent.filter((f) => /^test\/agent\/agent-/.test(f))).toHaveLength(10);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/agent-/.test(f))).toBe(false);
    // Slice 8 [automapal-orcie-be]: the 8 d114-* (host agent) files are in test/host/ and nowhere in the flat test/.
    expect(groups.host.filter((f) => /^test\/host\/d114-/.test(f))).toHaveLength(8);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/d114-/.test(f))).toBe(false);
    // Slice 9 [automapal-orcie-be]: the 7 local-* files are in test/local/ and nowhere in the flat test/.
    expect(groups.local.filter((f) => /^test\/local\/local-/.test(f))).toHaveLength(7);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/local-/.test(f))).toBe(false);
    // Slice 10 [automapal-orcie-be]: lan-* and pairing-* are in test/lan/ and nowhere in the flat test/.
    expect(groups.lan.filter((f) => /^test\/lan\/lan-/.test(f))).toHaveLength(5);
    expect(groups.lan.filter((f) => /^test\/lan\/pairing-/.test(f))).toHaveLength(3);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(lan|pairing)-/.test(f))).toBe(false);
    // Slice 11 [automapal-orcie-be]: d229-* in test/connectors/, d144-* in test/lan/, pairing.test in test/peers/, none left flat.
    expect(groups.connectors.filter((f) => /^test\/connectors\/d229-/.test(f))).toHaveLength(6);
    expect(groups.lan.filter((f) => /^test\/lan\/d144-/.test(f))).toHaveLength(4);
    expect(groups.peers).toContain("test/peers/pairing.test.ts");
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(d229-|d144-|pairing\.test)/.test(f))).toBe(false);
    // Slice 12 [automapal-orcie-be-4]: the model provider tests (claude, openai, openrouter, gemini, deepseek, hr, provider-*) are in
    // test/providers/ and none is left flat.
    expect(groups.providers).toHaveLength(32); // 17 + 15 from slice 24 [automapal-orcie-be-2]
    expect(groups.providers).toEqual(expect.arrayContaining(["test/providers/providers.test.ts", "test/providers/claude-provider.test.ts", "test/providers/d103-gemini.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(providers?[-.]|(claude|openai|deepseek|hr)-provider|openai-rules|openrouter-|gemini-|d103-|d112-|d138b-)/.test(f))).toBe(false);
    // Slice 13 [automapal-orcie-be-4]: docker-*, vm-* and resources* are in test/runtime/ and none is left flat.
    expect(groups.runtime).toHaveLength(13); // 7 + 6 from slice 24 [automapal-orcie-be-2]
    expect(groups.runtime).toEqual(expect.arrayContaining(["test/runtime/docker-runtime.test.ts", "test/runtime/vm-wiring.test.ts", "test/runtime/resources.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(docker-|vm-|resources[-.])/.test(f))).toBe(false);
    // Slice 14 [automapal-orcie-be-4]: d97a-* (instance key, cert, order) and d107-* (CLI, listener, tailscale) are in test/instance/.
    expect(groups.instance.filter((f) => /^test\/instance\/d97a-/.test(f))).toHaveLength(3);
    expect(groups.instance.filter((f) => /^test\/instance\/d107-/.test(f))).toHaveLength(3);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(d97a-|d107-)/.test(f))).toBe(false);
    // Slice 12 [automapal-orcie-be]: the 6 cloud-* files are in test/cloud/ and nowhere in the flat test/.
    expect(groups.cloud.filter((f) => /^test\/cloud\/cloud-/.test(f))).toHaveLength(6);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/cloud-/.test(f))).toBe(false);
    // Slice 13 [automapal-orcie-be]: the 9 642-* files are in test/skills/ and nowhere in the flat test/.
    expect(groups.skills.filter((f) => /^test\/skills\/642-/.test(f))).toHaveLength(9);
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/642-/.test(f))).toBe(false);
    // Slice 14 [automapal-orcie-be]: the 16 security files (taint, relaxed mode, gates, redaction, secrets in chat, audit) are in test/security/.
    expect(groups.security).toHaveLength(16);
    expect(groups.security).toEqual(expect.arrayContaining(["test/security/tool-gate.test.ts", "test/security/redact.test.ts", "test/security/d102-relaxed.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(audit-gaps|code-host|credentials|cross-turn-token|d102-|d108-host-relaxed|d145-|d207-|d211-|d224-|d34-|egress-recheck|redact|tool-detail-redact|tool-gate)/.test(f))).toBe(false);
    // Slice 15 [automapal-orcie-be]: the 13 agent tool files (activity, requests, tasks, report, memory, search, self-edit, profile) are in test/tools/.
    expect(groups.tools).toHaveLength(13);
    expect(groups.tools).toEqual(expect.arrayContaining(["test/tools/memory.test.ts", "test/tools/self-edit-flow.test.ts", "test/tools/sqlite-activity.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(activity-|d124-|gpt-dm-ids|memory|profile|requests|search|self-edit|sqlite-activity|tasks)/.test(f))).toBe(false);
    // Slice 16 [automapal-orcie-be]: the 12 conversation router files (routing, wake cap, D87, D140, notices, reply last block, recall) are in test/router/.
    expect(groups.router).toHaveLength(12);
    expect(groups.router).toEqual(expect.arrayContaining(["test/router/routing.test.ts", "test/router/wake-cap.test.ts", "test/router/d87-claim.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(d140-locale|d140d-language|d87-claim|d87-history|fake-echo-no-mention|notice-codes|notice-gate|notice-reasons|recall-full-history|reply-last-block|routing|wake-cap)\.test\.ts$/.test(f))).toBe(false);
    // Slice 24 [automapal-orcie-be-2]: the leftovers (docs/walks/680-leftovers.md) for providers/ (sign-in, switch, images, model proxy),
    // runtime/ (engine, Colima VM, disk, sudo) and instance/ (listeners the owner switches) are in those folders.
    expect(groups.providers).toEqual(expect.arrayContaining(["test/providers/claude-signin.test.ts", "test/providers/d100-switch.test.ts", "test/providers/model-proxy.test.ts"]));
    expect(groups.runtime).toEqual(expect.arrayContaining(["test/runtime/engine.test.ts", "test/runtime/system-vm.test.ts", "test/runtime/d71-sudo.test.ts"]));
    expect(groups.instance).toEqual(expect.arrayContaining(["test/instance/live-listeners.test.ts", "test/instance/public-cli.test.ts", "test/instance/public-mode.test.ts"]));
    expect([...groups.listeners, ...groups.units].some((f) => /^test\/(account-models|b385-|claude-signin|claude-token|codex-hire|d100-switch|d138-retired|d148-|d49-|images-building-|model-proxy|colima-host-block|d71-sudo|disk-size|engine|system-vm|live-listeners|public-cli|public-mode)[.-]/.test(f))).toBe(false);
  });

  it("sorts a flat test/ file by whether it starts a listener", () => {
    expect(groupOf(`const s = await ${START}({})`)).toBe("listeners");
    expect(groupOf(`const h = ${CREATE}handler); h.lis` + "ten(0)")).toBe("listeners");
    expect(groupOf("new DatabaseSync(path)")).toBe("units");
    expect(groupOf("restartServerish()")).toBe("units");
  });

  it("keeps this file itself in units", () => {
    expect(serverTestGroups(serverDir).units).toContain("test/test-groups.test.ts");
  });
});
