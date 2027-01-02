// [automapal-orcie-be-2] #680 slice 1: the three server projects of the root vitest.config.mts cover packages/server/test once.
// #680 step 4 [automapal-orcie-fe-2]: server/peers is the test/peers/ folder; the flat test/ splits by content.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FLAT_FILES, GROUP_FOLDERS, SERVER_GROUPS, serverTestGroups } from "./test-groups.js";

const serverDir = new URL("../", import.meta.url).pathname;

describe("server test groups", () => {
  it("puts every test file under test/ in exactly one group, and every folder group has files", () => {
    const groups = serverTestGroups(serverDir);
    const all = SERVER_GROUPS.flatMap((g) => groups[g]);
    // Recursive: a test in a new folder that no group reads would run in no project of the root config.
    const files = readdirSync(new URL("./", import.meta.url), { recursive: true }).map(String)
      .filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`).sort();
    expect([...all].sort()).toEqual(files);
    expect(new Set(all).size).toBe(all.length);
    // Every folder group has files. listeners and units are what is left in the flat test/; after slice 18 no listener file is
    // left there, so they may be empty ([automapal-orcie-be], #680 slice 18), and a new flat file still lands in one by content.
    for (const g of GROUP_FOLDERS) expect(groups[g].length, g).toBeGreaterThan(0);
  });

  it("server/peers is the test/peers/ folder, and no c3-*/c4-* file is left in the flat test/", () => {
    const groups = serverTestGroups(serverDir);
    expect(groups.peers.every((f) => f.startsWith("test/peers/"))).toBe(true);
    expect(groups.units.filter((f) => /^test\/c[34]-/.test(f))).toEqual([]);
  });

  it("each group folder is its own group, and every folder of test/ is a group (#680 step 4, [automapal-orcie-be-4])", () => {
    const groups = serverTestGroups(serverDir);
    for (const g of GROUP_FOLDERS) expect(groups[g].every((f) => f.startsWith(`test/${g}/`)), g).toBe(true);
    const folders = readdirSync(new URL("./", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    expect(folders).toEqual([...GROUP_FOLDERS].sort());
    expect(groups.signin).toContain("test/signin/d109-password.test.ts");
    expect(groups.signin).toContain("test/signin/d1632-audit.test.ts"); // #1632 acceptance audit [automapal-orcie-be-3]
    // Slice 3 [automapal-orcie-be-4]: the moved files are in their folders' groups and no longer in listeners.
    expect(groups.core).toEqual(expect.arrayContaining(["test/core/server.e2e.test.ts", "test/core/turn-retry.test.ts", "test/core/d91-review.test.ts", "test/core/sqlite-setup.test.ts"]));
    expect(groups.core).toHaveLength(4);
    expect(groups.cloud).toContain("test/cloud/c1-instance.test.ts"); // slice 12 added cloud-* here [automapal-orcie-be]
    expect(groups.external).toHaveLength(14); // plus d1661-audit (#1661 acceptance audit) [automapal-orcie-be], plus external-api (§9.2) [automapal-orcie-be-2], plus d1661-external-devices (d1661 test 7) [automapal-orcie-fe-2], plus byo-ask (§9.4) [automapal-orcie-be-4], plus byo-claims (§9.7) [automapal-orcie-be-4], plus external-adapters-shipped (§9.8 test 1) [automapal-orcie-be-3], plus d1631-audit (#1631 acceptance audit) [automapal-orcie-be-2], plus external-tools (Q147) [automapal-orcie-fe]
    expect(groups.external).toContain("test/external/byo-claims.test.ts");
    expect(groups.external).toContain("test/external/byo-ask.test.ts");
    expect(groups.external).toContain("test/external/external-adapters-shipped.test.ts");
    expect(groups.external).toContain("test/external/d1661-external-devices.test.ts");
    expect(groups.plugins).toContain("test/plugins/d1662-audit.test.ts"); // #1662 acceptance audit [automapal-orcie-be-2]
    expect(groups.plugins).toContain("test/plugins/d1795-audit.test.ts"); // #1795 acceptance audit [automapal-orcie-frontend]
    expect(groups.plugins).toContain("test/plugins/d1440-audit.test.ts"); // #1440 acceptance audit [automapal-orcie-fe-2]
    expect(groups.plugins).toContain("test/plugins/d1538-audit.test.ts"); // #1538 acceptance audit [automapal-orcie-frontend]
    expect(groups.plugins).toContain("test/plugins/d1592-audit.test.ts"); // #1592 acceptance audit [automapal-orcie-fe-3]
    expect(groups.plugins).toContain("test/plugins/q170-inbound-quota-reserve.test.ts"); // Q170 #84 upload reserve audit [automapal-orcie-be-2]
    expect(groups.codehost).toContain("test/codehost/d1017-audit.test.ts"); // #1017 acceptance audit [automapal-orcie-frontend]
    expect(groups.external).toContain("test/external/d1661-audit.test.ts");
    expect(groups.external).toContain("test/external/d1631-audit.test.ts");
    expect(groups.members).toHaveLength(45); // 14, plus 10 in slice 17, plus peer-owner-tag and remote-sender-labels (#223), plus d153-scoped-owner (D153) [automapal-orcie-be], plus d153-scoped-owner-qa2 [automapal-orcie-be2], plus d153-slice2 [automapal-orcie-be], plus d153-slice2-qa2 [automapal-orcie-be-2], plus d1780-browser-scope (#1780) [automapal-orcie-be], plus d1317-scoped-audit (#1317) [automapal-orcie-be], plus d1633-role-perms (#1633) [automapal-orcie-be-4], plus d1659-s1-must-fail (#1659) [automapal-orcie-be-4], plus d1672-evaluator (#1672 slice 2) [automapal-orcie-be-3], plus d1659-s2-sharing (#1659 slice 2) [automapal-orcie-be-4], plus d1659-s3-admins (#1659 slice 3) [automapal-orcie-be-4], plus d1672-policy-api (#1672 slice 3) [automapal-orcie-be-3], plus d1672-custom-roles (#1672 slice 4) [automapal-orcie-be-3], plus d1659-s4-revoke (#1659 slice 4) [automapal-orcie-be], plus d1672-audit (#1672 audit) [automapal-orcie-be], plus d1672-acceptance (#1672 audit) [automapal-orcie-be-3], plus d1824-configure-routes (#1824) [automapal-orcie-be], plus d1659-audit (#1659 audit) [automapal-orcie-be], plus d1633-audit (#1633 acceptance audit) [automapal-orcie-be-2], plus d1633-people-bulk (#1633 gap 7) [automapal-orcie-be-2], plus d3667-s2-store and d3667-s2-routes (D3667 slice 2) [automapal-orcie-be-2], less d1659-s2-sharing, d1672-policy-api and d1672-custom-roles (retired by D3667 slice 2) [automapal-orcie-be-2]
    expect(groups.members).toContain("test/members/d1659-audit.test.ts");
    expect(groups.members).toContain("test/members/d1633-audit.test.ts");
    expect(groups.members).toContain("test/members/d1633-people-bulk.test.ts");
    // Slice 4 [automapal-orcie-be-4]: the flat peer and D116/D88a member files joined peers/ and members/.
    expect(groups.peers).toEqual(expect.arrayContaining(["test/peers/peers.test.ts", "test/peers/peers-relay.test.ts", "test/peers/peer-registry.test.ts", "test/peers/peers-store-clock.test.ts"]));
    expect(groups.members).toEqual(expect.arrayContaining(["test/members/d116-member-dm.test.ts", "test/members/d88a-member-reach.test.ts"]));
    expect(groups.units.some((f) => /^test\/(peers?[-.]|peer-|d116-|d88a-)/.test(f))).toBe(false);
    expect(groups.units.some((f) => /^test\/(server\.e2e|c1-instance|turn-retry|external-|members?-)/.test(f))).toBe(false);
    // Slice 4 [automapal-orcie-be]: the room-* files are in test/rooms/ and nowhere in the flat test/.
    expect(groups.rooms).toHaveLength(32); // 18 after slice 25, plus room-link-answer (#198 C4) [automapal-orcie-be-2], plus 1639-pins (#1639) [automapal-orcie-be-4], plus d1669-todos and d1669-todo-close (#1669) [automapal-orcie-be], plus c4-byo-rooms (§9.6) [automapal-orcie-be-2], plus d1669-s3-todo-tools (#1669 slice 3) [automapal-orcie-be-4], plus room-policy (byo §9.5) [automapal-orcie-be-4], plus d1669-audit (#1669 audit) [automapal-orcie-be-2], plus d1639-audit (#1639 audit) [automapal-orcie-be], plus d1702-audit (#1702 audit) [automapal-orcie-be], plus d505-audit (#505 audit) [automapal-orcie-be-3], plus d484-audit (#484 audit) [automapal-orcie-be-3], plus d208-audit (#208 audit) [automapal-orcie-fe], plus d359-audit (#359 audit) [automapal-orcie-be-2]
    expect(groups.rooms).toContain("test/rooms/d359-audit.test.ts");
    expect(groups.rooms).toContain("test/rooms/d1669-audit.test.ts");
    expect(groups.units.some((f) => /^test\/room-/.test(f))).toBe(false);
    // Slice 5 [automapal-orcie-be]: browser-* and vault-* are in test/browser/ and nowhere in the flat test/.
    expect(groups.browser.filter((f) => /^test\/browser\/browser-/.test(f))).toHaveLength(16);
    expect(groups.browser.filter((f) => /^test\/browser\/vault-/.test(f))).toHaveLength(6);
    expect(groups.units.some((f) => /^test\/(browser|vault)-/.test(f))).toBe(false);
    // Slice 6 [automapal-orcie-be]: the 12 win-* files are in test/win/ and nowhere in the flat test/.
    expect(groups.win.filter((f) => /^test\/win\/win-/.test(f))).toHaveLength(12);
    expect(groups.units.some((f) => /^test\/win-/.test(f))).toBe(false);
    // Slice 7 [automapal-orcie-be]: the 10 agent-* files are in test/agent/ and nowhere in the flat test/.
    expect(groups.agent.filter((f) => /^test\/agent\/agent-/.test(f))).toHaveLength(10);
    expect(groups.agent).toContain("test/agent/d1717-audit.test.ts"); // #1717 acceptance audit [automapal-orcie-be-3]
    expect(groups.agent).toContain("test/agent/d393-audit.test.ts"); // #393 acceptance audit [automapal-orcie-fe-4]
    expect(groups.agent).toContain("test/agent/d199-audit.test.ts"); // #199 acceptance audit [automapal-orcie-be-4]
    expect(groups.agent).toContain("test/agent/d576-audit.test.ts"); // #576 acceptance audit [automapal-orcie-be]
    expect(groups.agent).toContain("test/agent/d2036-external-parity.test.ts"); // #2036 external-agent parity audit [automapal-orcie-be]
    expect(groups.units.some((f) => /^test\/agent-/.test(f))).toBe(false);
    // Slice 8 [automapal-orcie-be]: the 8 d114-* (host agent) files are in test/host/ and nowhere in the flat test/.
    expect(groups.host.filter((f) => /^test\/host\/d114-/.test(f))).toHaveLength(8);
    expect(groups.units.some((f) => /^test\/d114-/.test(f))).toBe(false);
    // Slice 9 [automapal-orcie-be]: the 7 local-* files are in test/local/ and nowhere in the flat test/.
    expect(groups.local.filter((f) => /^test\/local\/local-/.test(f))).toHaveLength(7);
    expect(groups.units.some((f) => /^test\/local-/.test(f))).toBe(false);
    // Slice 10 [automapal-orcie-be]: lan-* and pairing-* are in test/lan/ and nowhere in the flat test/.
    expect(groups.lan.filter((f) => /^test\/lan\/lan-/.test(f))).toHaveLength(6); // + lan-manager-port (flaky-load-waits r2) [automapal-orcie-be-2]
    expect(groups.lan.filter((f) => /^test\/lan\/pairing-/.test(f))).toHaveLength(3);
    expect(groups.units.some((f) => /^test\/(lan|pairing)-/.test(f))).toBe(false);
    // Slice 11 [automapal-orcie-be]: d229-* in test/connectors/, d144-* in test/lan/, pairing.test in test/peers/, none left flat.
    expect(groups.connectors.filter((f) => /^test\/connectors\/d229-/.test(f))).toHaveLength(7); // 6, plus d229-closing (#229 s7) [automapal-orcie-be]
    expect(groups.lan.filter((f) => /^test\/lan\/d144-/.test(f))).toHaveLength(4);
    expect(groups.peers).toContain("test/peers/pairing.test.ts");
    expect(groups.units.some((f) => /^test\/(d229-|d144-|pairing\.test)/.test(f))).toBe(false);
    // Slice 12 [automapal-orcie-be-4]: the model provider tests (claude, openai, openrouter, gemini, deepseek, hr, provider-*) are in
    // test/providers/ and none is left flat.
    expect(groups.providers).toHaveLength(41); // 17 + 15 from slice 24, + 2 for #1007 [automapal-orcie-be-2], + i1001-openai-only (#1001) [automapal-orcie-be-4], + beta-drops (D46) [automapal-orcie-be-3], + d1007-audit (#1007 audit) [automapal-orcie-be], + d562-audit (#562) [automapal-orcie-be-3], + d210-audit (#210 audit) [automapal-orcie-be], + d474-audit (#474 audit) [automapal-orcie-be-3], + d1001-audit (#1001) [automapal-orcie-be-3]
    expect(groups.providers).toEqual(expect.arrayContaining(["test/providers/providers.test.ts", "test/providers/claude-provider.test.ts", "test/providers/d103-gemini.test.ts"]));
    expect(groups.units.some((f) => /^test\/(providers?[-.]|(claude|openai|deepseek|hr)-provider|openai-rules|openrouter-|gemini-|d103-|d112-|d138b-)/.test(f))).toBe(false);
    // Slice 13 [automapal-orcie-be-4]: docker-*, vm-* and resources* are in test/runtime/ and none is left flat.
    expect(groups.runtime).toHaveLength(17); // 7 + 6 from slice 24, + d152-ro-volume-gc (#405) [automapal-orcie-be-2], + disk-cleanup-server (#1470) [automapal-orcie-be-2], + d455-audit (#455 audit) [automapal-orcie-be-4], + d225-audit (#225 audit) [automapal-orcie-be-4]
    expect(groups.runtime).toEqual(expect.arrayContaining(["test/runtime/docker-runtime.test.ts", "test/runtime/vm-wiring.test.ts", "test/runtime/resources.test.ts"]));
    expect(groups.units.some((f) => /^test\/(docker-|vm-|resources[-.])/.test(f))).toBe(false);
    // Slice 14 [automapal-orcie-be-4]: d97a-* (instance key, cert, order) and d107-* (CLI, listener, tailscale) are in test/instance/.
    expect(groups.instance.filter((f) => /^test\/instance\/d97a-/.test(f))).toHaveLength(3);
    expect(groups.instance.filter((f) => /^test\/instance\/d107-/.test(f))).toHaveLength(3);
    expect(groups.units.some((f) => /^test\/(d97a-|d107-)/.test(f))).toBe(false);
    // Slice 12 [automapal-orcie-be]: the 6 cloud-* files are in test/cloud/ and nowhere in the flat test/.
    expect(groups.cloud.filter((f) => /^test\/cloud\/cloud-/.test(f))).toHaveLength(6);
    expect(groups.units.some((f) => /^test\/cloud-/.test(f))).toBe(false);
    // Slice 13 [automapal-orcie-be]: the 9 642-* files are in test/skills/ and nowhere in the flat test/.
    expect(groups.skills.filter((f) => /^test\/skills\/642-/.test(f))).toHaveLength(9);
    expect(groups.units.some((f) => /^test\/642-/.test(f))).toBe(false);
    // Slice 14 [automapal-orcie-be]: the 16 security files (taint, relaxed mode, gates, redaction, secrets in chat, audit) are in test/security/.
    expect(groups.security).toHaveLength(24); // 16, plus d224-audit (#224 audit) [automapal-orcie-be], plus d211-audit (#211) [automapal-orcie-be-4], plus d211-q47-constant-time (Q47) [automapal-orcie-be-4], plus audit-exclude (#1007) [automapal-orcie-be-2], gitlab-token-check, code-host-gitlab (#1017) [automapal-orcie-be-3], code-host-paths (#1704) [automapal-orcie-be-4], code-host-paths-qa2 (#1704) [automapal-orcie-be-2]
    expect(groups.security).toEqual(expect.arrayContaining(["test/security/tool-gate.test.ts", "test/security/redact.test.ts", "test/security/d102-relaxed.test.ts"]));
    expect(groups.units.some((f) => /^test\/(audit-gaps|code-host|credentials|cross-turn-token|d102-|d108-host-relaxed|d145-|d207-|d211-|d224-|d34-|egress-recheck|redact|tool-detail-redact|tool-gate)/.test(f))).toBe(false);
    // Slice 15 [automapal-orcie-be]: the 13 agent tool files (activity, requests, tasks, report, memory, search, self-edit, profile) are in test/tools/.
    expect(groups.tools).toHaveLength(15); // 13, plus d645-audit (#645) [automapal-orcie-fe], plus d372-audit (#372) [automapal-orcie-frontend]
    expect(groups.tools).toContain("test/tools/d372-audit.test.ts"); // #372 acceptance audit [automapal-orcie-frontend]
    expect(groups.tools).toEqual(expect.arrayContaining(["test/tools/memory.test.ts", "test/tools/self-edit-flow.test.ts", "test/tools/sqlite-activity.test.ts"]));
    expect(groups.units.some((f) => /^test\/(activity-|d124-|gpt-dm-ids|memory|profile|requests|search|self-edit|sqlite-activity|tasks)/.test(f))).toBe(false);
    // Slice 16 [automapal-orcie-be]: the 12 conversation router files (routing, wake cap, D87, D140, notices, reply last block, recall) are in test/router/.
    expect(groups.router).toHaveLength(16); // + d183-audit (#183 acceptance audit) [automapal-orcie-be-3], + 1662-guest-wake (#1662 s2) [automapal-orcie-be-2], + d407-audit (#407 acceptance audit) [automapal-orcie-fe-4]; + d373-audit (#373) [automapal-orcie-fe-2]
    expect(groups.router).toEqual(expect.arrayContaining(["test/router/routing.test.ts", "test/router/wake-cap.test.ts", "test/router/d87-claim.test.ts"]));
    expect(groups.units.some((f) => /^test\/(d140-locale|d140d-language|d87-claim|d87-history|fake-echo-no-mention|notice-codes|notice-gate|notice-reasons|recall-full-history|reply-last-block|routing|wake-cap)\.test\.ts$/.test(f))).toBe(false);
    // Slice 20 [automapal-orcie-be-4]: the 20 install files (install.sh, launcher, server install, update, #643 SEA CLI, #643's release binaries, #213 launcher PATH [automapal-orcie-be-2]) are in test/install/.
    // #643 step 3 [automapal-orcie-be-4] adds the server e2e script test (21).
    // #191 QA-1 [automapal-orcie-be] adds install.sh's version and redirect checks (22).
    // #351 [automapal-orcie-be-2] adds the parallel stop test (23).
    // #351 QA [automapal-orcie-be-4] adds the containers-left-running test (24).
    // #1538 [automapal-orcie-be-2] adds the `orcie plugin` wiring test (25).
    // #643 audit [automapal-orcie-be] adds the Q14 audit (26).
    // #231/#213 audit [automapal-orcie-be] adds the Q32 audit (27).
    // Q41 #233 audit [automapal-orcie-be-3] adds the watchdog audit (28).
    expect(groups.install).toHaveLength(28);
    expect(groups.install).toEqual(expect.arrayContaining(["test/install/d187-install.test.ts", "test/install/orcie-wrapper.test.ts", "test/install/d121-update.test.ts", "test/install/p643-release-binaries.test.ts", "test/install/p643-server-e2e.test.ts"]));
    expect(groups.units.some((f) => /^test\/(autostart|d117-|d121-|d139-|d142-|d187-|d203-scenario30|d231-|launcher-commands|orcie-wrapper|p643-|safe-cwd|server-env-passthrough)/.test(f))).toBe(false);
    // Slice 21 [automapal-orcie-be-4]: the 11 ops files (fleet, doctor, drain, data dir, second stack, export/import) are in test/ops/;
    // #200 [automapal-orcie-be-2] adds the walk-200 script test (12);
    // #1470 [automapal-orcie-be-3] adds the disk-cleanup switch test (13);
    // #386 [automapal-orcie-be] adds the reset name-release audit (14);
    // #453 audit [automapal-orcie-be] adds the Q58 audit (15).
    // Q65 [automapal-orcie-be-4]: + d641-audit (#641 acceptance audit), so 16.
    // Q174 [automapal-orcie-be]: + q174-doctor-lan-https-audit (#181), so 18.
    // [automapal-commander] rebuild: + d213-audit (Q178 #213 audit) [automapal-orcie-be], so 19.
    // [automapal-commander] rebuild: + d179-audit (#179 audit, Q176) [automapal-orcie-be-4], so 20.
    // Q177 #193 audit [automapal-orcie-be-2]: + d193-audit, so 21.
    // Q180 [automapal-orcie-be-4]: + d176-audit (#176 audit), so 22 ([automapal-commander] rebuild on main).
    // Q181 [automapal-orcie-be]: + d180-audit (#180 acceptance audit), so 23 ([automapal-commander] rebuild on main).
    expect(groups.ops).toHaveLength(23); // plus d385-audit (#385 acceptance audit) [automapal-orcie-be], + d213-audit (Q178 #213 audit) [automapal-orcie-be], + d179-audit (#179 audit, Q176) [automapal-orcie-be-4]
    expect(groups.ops).toEqual(expect.arrayContaining(["test/ops/ops.test.ts", "test/ops/fleet-cli.test.ts", "test/ops/d131-export.test.ts"]));
    expect(groups.units.some((f) => /^test\/(d131-|data-dir-lock|doctor-route|drain-|fleet-|ops\.|stack\.)/.test(f))).toBe(false);
    // Slice 22 [automapal-orcie-be-4]: the 7 http files (route table, static files, keep-alive, test switches) are in test/http/.
    expect(groups.http).toHaveLength(7);
    expect(groups.http).toEqual(expect.arrayContaining(["test/http/route-registry.test.ts", "test/http/static-files.test.ts", "test/http/keep-alive.test.ts"]));
    expect(groups.units.some((f) => /^test\/(contract|keep-alive|keepalive-drain|release-check-routes|route-registry|static-files|test-switches)\./.test(f))).toBe(false);
    // Slice 23 [automapal-orcie-be-4]: hiring (5), files (3), usage (4) and support (3) are in their own folders.
    // #1317 [automapal-orcie-be-3]: + d125-manager-limits (1329) and d125-manager-self-edit (1324), so 7; + d125-manager-requests (1348), so 8; + d125-manager-readonly, so 9.
    // #1717 [automapal-orcie-be]: + d1717-hr-capabilities, so 10.
    // Q74 [automapal-orcie-be-4]: + d206-audit, so 11.
    expect(groups.hiring).toHaveLength(11);
    expect(groups.hiring).toEqual(expect.arrayContaining(["test/hiring/hiring.test.ts", "test/hiring/hire-plan.test.ts", "test/hiring/d206-hr-org.test.ts", "test/hiring/d125-manager-limits.test.ts", "test/hiring/d125-manager-self-edit.test.ts", "test/hiring/d125-manager-requests.test.ts", "test/hiring/d125-manager-readonly.test.ts", "test/hiring/d206-audit.test.ts"]));
    // Q171 [automapal-orcie-be-3]: + q171-file-delete-audit, so 4.
    expect(groups.files).toHaveLength(4);
    expect(groups.files).toEqual(expect.arrayContaining(["test/files/files.test.ts", "test/files/file-tools.test.ts", "test/files/d85-orphan-file-bytes.test.ts", "test/files/q171-file-delete-audit.test.ts"]));
    expect(groups.usage).toHaveLength(6);
    expect(groups.usage).toEqual(expect.arrayContaining(["test/usage/d120-usage.test.ts", "test/usage/d374-usage-buckets.test.ts", "test/usage/d454-by-model.test.ts", "test/usage/d454-audit.test.ts", "test/usage/d374-audit.test.ts"]));
    expect(groups.support).toHaveLength(3);
    expect(groups.support).toEqual(expect.arrayContaining(["test/support/test-rsa.test.ts", "test/support/fake-provider-turns-cap.test.ts", "test/support/fake-provider-script-for-agent.test.ts"]));
    expect(groups.units.some((f) => /^test\/(d125-managers|d206-hr-org|hire-plan|hiring|d85-orphan|file-tools|files|d120-usage|d374-usage|d454-by-model|fake-provider-|test-rsa)[.-]/.test(f))).toBe(false);
    // Slice 25 [automapal-orcie-be-4]: 9 more rooms files (rooms/ is 18) and the lan, connectors, external, host and core singles left the flat test/.
    expect(groups.rooms).toEqual(expect.arrayContaining(["test/rooms/d106-rooms.test.ts", "test/rooms/trust-room.test.ts", "test/rooms/new-agent-room-flow.test.ts"]));
    expect(groups.lan).toContain("test/lan/c2-lan-pairing.test.ts");
    expect(groups.connectors).toContain("test/connectors/connected-agents.test.ts");
    expect(groups.external).toContain("test/external/d203-scenario43.test.ts");
    expect(groups.host).toContain("test/host/d195-tmux-link.test.ts");
    expect(groups.host).toContain("test/host/d194-audit.test.ts"); // #194 acceptance audit [automapal-orcie-be-3]
    expect(groups.host).toContain("test/host/d195-audit.test.ts"); // #195 acceptance audit [automapal-orcie-be-2]
    expect(groups.units.some((f) => /^test\/(archived-rooms|d105-|d106-|d119-|d85-room|d91-|new-agent-room|trust-room|c2-lan|connected-agents|d203-|d195-|sqlite-setup)/.test(f))).toBe(false);
    // Slice 24 [automapal-orcie-be-2]: the leftovers (docs/walks/680-leftovers.md) for providers/ (sign-in, switch, images, model proxy),
    // runtime/ (engine, Colima VM, disk, sudo) and instance/ (listeners the owner switches) are in those folders.
    expect(groups.providers).toEqual(expect.arrayContaining(["test/providers/claude-signin.test.ts", "test/providers/d100-switch.test.ts", "test/providers/model-proxy.test.ts"]));
    expect(groups.runtime).toEqual(expect.arrayContaining(["test/runtime/engine.test.ts", "test/runtime/system-vm.test.ts", "test/runtime/d71-sudo.test.ts"]));
    expect(groups.instance).toEqual(expect.arrayContaining(["test/instance/live-listeners.test.ts", "test/instance/public-cli.test.ts", "test/instance/public-mode.test.ts"]));
    expect(groups.units.some((f) => /^test\/(account-models|b385-|claude-signin|claude-token|codex-hire|d100-switch|d138-retired|d148-|d49-|images-building-|model-proxy|colima-host-block|d71-sudo|disk-size|engine|system-vm|live-listeners|public-cli|public-mode)[.-]/.test(f))).toBe(false);
    // Slice 17 [automapal-orcie-be]: 10 D115 owner, invite and display-name files joined members/; 14 pairing, guest and restricted files joined peers/.
    expect(groups.peers).toHaveLength(49); // 33, plus 14 in slice 17, plus d223-peer-room-e2e (#223) [automapal-orcie-be], plus d2036-external-peer (#2036 gap 5, Q148) [automapal-orcie-fe-3]
    expect(groups.members).toEqual(expect.arrayContaining(["test/members/d115-router.test.ts", "test/members/invites.test.ts", "test/members/stream-filter.test.ts"]));
    expect(groups.peers).toEqual(expect.arrayContaining(["test/peers/sqlite-pairing.test.ts", "test/peers/restricted-turn.test.ts", "test/peers/c198-remove-orcie.test.ts"]));
    expect(groups.units.some((f) => /^test\/(d108-relaxed|d113-invite-links|d115-approvals|d115-dm-privacy|d115-names|d115-router|display-name|invites|invites-routes|stream-filter|c198-invites-expire|c198-remove-orcie|d111-dup-names|d111-wired|d128-delivery-store|d98-owner-api|guest-restricted-wired|invite-client|name-statement|net-pending|paired-peer|restricted-gate|restricted-turn|sqlite-pairing)\.test\.ts$/.test(f))).toBe(false);
    // Slice 18 [automapal-orcie-be]: 10 browser-sidecar, vault-request and fill-guard files joined browser/; 5 2FA and IdP files joined signin/; 3 D143/D92 files joined cloud/.
    expect(groups.browser).toHaveLength(39); // 22, plus 10 in slice 18, plus profile-seed (#635) [automapal-orcie-be-3], plus d633-audit (#633 audit) [automapal-orcie-be], plus d596-audit (#596 audit) [automapal-orcie-fe-3], plus d568-audit (#568 audit) [automapal-orcie-be], plus d636-audit (#636 audit) [automapal-orcie-fe-2], plus d634-audit (#634) [automapal-orcie-be-2], plus d635-audit (#635 audit) [automapal-orcie-be]
    expect(groups.signin).toHaveLength(26); // 8, plus 5 in slice 18, plus password-hash (flaky-load-waits r4) [automapal-orcie-be-2], plus 1632-identity-links (#1632) [automapal-orcie-be]; plus 1632-signin-sources (#1632 slice 2) [automapal-orcie-be-4]; plus 1632-group-roles (#1632 slice 4) [automapal-orcie-be-4]; plus 1660-session-policy (#1660 slice 2) [automapal-orcie-be-4]; plus 1660-signout (#1660 slice 4) [automapal-orcie-be-4]; plus 1660-devices (#1660 slice 3) [automapal-orcie-be-4]; plus 1632-google-join (#1632 slice 3) [automapal-orcie-be-4]; plus 1672-signin-groups (#1672 criterion 5) [automapal-orcie-be-4]; plus 1672-group-loss (#1672 criterion 9) [automapal-orcie-be-2]; plus 1660-acceptance (#1660 audit) [automapal-orcie-be-3]; plus d1632-audit (#1632 audit) [automapal-orcie-be-3]; plus q187-remove-person (Q187) [automapal-orcie-fe-2]
    expect(groups.cloud).toHaveLength(25); // 7, plus 3 in slice 18, plus d84-link-notice (GAPS 163), plus d388-audit (#388 audit) [automapal-orcie-be], plus d201-audit (#201 audit) [automapal-orcie-fe-3], plus 3242-cloud-members [automapal-orcie-be-4], plus q150c-cloud-call, q150c-push-envelope, q150c-push-intake, q150c-chat-call-wire and q150c-hook-verify-cloud (Q150c) [automapal-orcie-fe-3], plus q163-cloud-upload (Q163) [automapal-orcie-be-2], plus q165-cloud-fileget (Q165) [automapal-orcie-be-3], plus q164-upload-fileref (Q164) [automapal-orcie-be-4], plus q159-cloud-pairing, q159-chat-pair-wire and q159-cloud-settings (Q159) [automapal-orcie-fe-2]
    expect(groups.browser).toEqual(expect.arrayContaining(["test/browser/apparmor-profile.test.ts", "test/browser/d67-fill-guard.test.ts", "test/browser/release-live-host.test.ts"]));
    expect(groups.signin).toEqual(expect.arrayContaining(["test/signin/twofa.test.ts", "test/signin/d94.test.ts", "test/signin/idp-checker-fixtures.test.ts"]));
    expect(groups.cloud).toEqual(expect.arrayContaining(["test/cloud/d143-connect.test.ts", "test/cloud/d92-cloud-profile.test.ts"]));
    expect(groups.units.some((f) => /^test\/(apparmor-profile|chromium-policy|d122-vault-request|d129-browser-calls|d130-help-resume|d62-on-demand|d67-fill-guard|d67-fill-hold|p633-download-limit|release-live-host|d141-2fa-enroll|d94|idp-checker|idp-checker-fixtures|twofa|d143-connect|d143-device-link|d92-cloud-profile)\.test\.ts$/.test(f))).toBe(false);
  });

  it("keeps only this file in the flat test/: a new test goes in a folder (#680 slice 18, [automapal-orcie-be])", () => {
    const msg = "move each new test file into a folder of test/ (one of GROUP_FOLDERS in test/test-groups.ts, or a new folder added there); the flat test/ holds only test-groups.test.ts";
    expect(serverTestGroups(serverDir).units, msg).toEqual(FLAT_FILES);
  });
});
