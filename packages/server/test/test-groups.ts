// #680 slice 1 [automapal-orcie-be-2]: packages/server/test is one flat folder, so the root vitest.config.mts splits it into three
// projects that can run on their own (tools/test-target.sh), until step 4 moves the files into leaf folders:
//   server/peers      test/peers/ (c3-* and c4-*: peers, cloud chat), the first folder moved out of the flat test/ (#680 step 4,
//                     [automapal-orcie-fe-2]); a file there may import only that folder, src/ and test-support/ (tools/check-test-imports.sh)
//   server/signin     test/signin/ (passwords, two-step, owner bind, co-owners, sessions, Google sign-in): the slowest of the flat
//                     files after peers (d109 83 s, d137 59 s), moved next (#680 step 4, [automapal-orcie-be-4])
//   server/core       test/core/ (server.e2e, turn-retry), server/cloud test/cloud/ (c1-instance), server/external test/external/
//                     (connected agents and orcie-external), server/members test/members/ (member-* and members-*): the next
//                     slowest flat files (server.e2e 54 s, c1-instance 48 s, turn-retry 47 s), slice 3 ([automapal-orcie-be-4])
//                     Slice 4 ([automapal-orcie-be-4]): the flat peers*, peer-registry files joined peers/ and d116-*, d88a joined members/
//   server/rooms      test/rooms/ (room-*: C4 room link, guest, receiver, pending, files, activity), slice 4 ([automapal-orcie-be])
//   server/browser    test/browser/ (browser-* and vault-*: the agent browser, its sidecar, downloads and help, the vault),
//                     slice 5 ([automapal-orcie-be])
//   server/win        test/win/ (win-*: Windows and cross-platform paths, autostart, engine, host block, tar), slice 6 ([automapal-orcie-be])
//   server/agent      test/agent/ (agent-*: agent containers, disks, limits, readiness, tools, wiring, activity), slice 7 ([automapal-orcie-be])
//   server/host       test/host/ (d114-*: D114 host agents on the Mac: switch, hire, tmux, files, MCP tools, tunnel, wired), slice 8 ([automapal-orcie-be])
//   server/local      test/local/ (local-*: #558 local model endpoints, the #562 bridge, the local-address refusals), slice 9 ([automapal-orcie-be])
//   server/lan        test/lan/ (lan-* and pairing-*: D136 home-network listener and live view, D98 and M1 pairing), slice 10; d144-*
//                     (D144 home-network HTTPS name and certificate), slice 11 ([automapal-orcie-be])
//   server/connectors test/connectors/ (d229-*: #229 HTTPS connectors for commercial agents: stream, metering, rate, egress,
//                     security), slice 11; pairing.test (domain/pairing, org pairing) went to test/peers/ ([automapal-orcie-be])
//   server/providers  test/providers/ (claude, openai, openrouter, gemini, deepseek and HR providers, provider keys, accounts and
//                     models), slice 12 ([automapal-orcie-be-4])
//   server/runtime    test/runtime/ (docker-*, vm-*, resources*: the container runtime, the VM and agent resources), slice 13
//                     ([automapal-orcie-be-4])
//   server/instance   test/instance/ (d97a-*: the instance key, cert and order; d107-*: the CLI, listener and tailscale), slice 14
//                     ([automapal-orcie-be-4])
//   server/cloud      also cloud-* (C0/D40 cloud client, sign-in, routes, wiring, D92 conformance, #388 switch), slice 12 ([automapal-orcie-be])
//   server/skills     test/skills/ (642-*: #642 the owner's skills and MCP connectors, remote and stdio, for container and host
//                     agents), slice 13 ([automapal-orcie-be])
//   server/security   test/security/ (taint, D102 relaxed mode, tool gates, redaction, secrets in chat, audit, credentials, D34 label,
//                     egress recheck), slice 14 ([automapal-orcie-be])
//   server/tools      test/tools/ (agent tools: activity, requests, tasks, D124 report, memory, search, self-edit, profile), slice 15
//                     ([automapal-orcie-be])
//   server/router     test/router/ (conversation router: routing, wake cap, D87 claim and history, D140 locale and language,
//                     notices, reply last block, full-history recall), slice 16 ([automapal-orcie-be])
//   server/install    test/install/ (install.sh, the ./orcie launcher, server install, update, mirrors, autostart, safe cwd),
//                     slice 20 ([automapal-orcie-be-4])
//   server/ops        test/ops/ (fleet, doctor, drain, the data dir lock, a second stack, D131 export and import, ops CLI),
//                     slice 21 ([automapal-orcie-be-4])
//   server/http       test/http/ (the contract, the route table, static files, keep-alive and drain, release-check routes,
//                     test switches), slice 22 ([automapal-orcie-be-4])
//   server/hiring     test/hiring/ (hiring and its caps, hire plans, managers, the HR org), slice 23 ([automapal-orcie-be-4])
//   server/files      test/files/ (uploads, file tools, orphan file bytes), slice 23 ([automapal-orcie-be-4])
//   server/usage      test/usage/ (D120 usage and its route, usage buckets, by-model), slice 23 ([automapal-orcie-be-4])
//   server/support    test/support/ (checks of the test helpers: the fake provider, the test RSA key), slice 23 ([automapal-orcie-be-4])
//   slice 25 ([automapal-orcie-be-4]): 9 more files in test/rooms/ (D105-D119, D85, D91 room note, trust room) and
//                     c2-lan-pairing, connected-agents, d203-scenario43, d195-tmux-link, d91-review and sqlite-setup in lan/,
//                     connectors/, external/, host/ and core/
//   slice 17 ([automapal-orcie-be]): D115 owner, invite and display-name files joined members/; pairing,
//                     guest, restricted and name files joined peers/
//                     Slice 18 ([automapal-orcie-be]): sidecar, vault-request and fill-guard files joined browser/; 2FA and
//                     IdP checker files joined signin/; D143 connect, device link and D92 cloud profile joined cloud/
//   server/listeners  every flat test/ file that starts a server or a real listener (empty since slice 18 [automapal-orcie-be];
//                     an empty group has no project, so tools/test-target.sh --list leaves it out)
//   server/units      the rest of the flat test/: stores, parsers and pure functions, no listener
// Each file is in exactly one group (test/test-groups.test.ts). A new file joins a group by its folder, or (in the flat test/) by
// its content, with no list to edit.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The groups that are a folder of test/ (its name), each its own project; a folder of test/ not listed here runs in no project. */
export const GROUP_FOLDERS = ["peers", "signin", "core", "cloud", "external", "members", "rooms", "browser", "win", "agent", "host", "local", "lan", "connectors", "providers", "runtime", "instance", "skills", "security", "tools", "router", "install", "ops", "http", "hiring", "files", "usage", "support"] as const;
type FolderGroup = (typeof GROUP_FOLDERS)[number];
export type ServerGroup = FolderGroup | "listeners" | "units";
export const SERVER_GROUPS: readonly ServerGroup[] = [...GROUP_FOLDERS, "listeners", "units"];

const LISTENS = /\bstartServer\b|\bcreateServer\(|\.listen\(/;

/** The group of a file in the flat test/ folder, by what it does (a folder's files are that folder's group). */
export function groupOf(src: string): Exclude<ServerGroup, FolderGroup> {
  return LISTENS.test(src) ? "listeners" : "units";
}

/** The test files of each group, as paths relative to packages/server (vitest's `include` for that project). */
export function serverTestGroups(serverDir: string): Record<ServerGroup, string[]> {
  const out = Object.fromEntries(SERVER_GROUPS.map((g) => [g, [] as string[]])) as Record<ServerGroup, string[]>;
  const testDir = join(serverDir, "test");
  const tests = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".test.ts")).sort();
  for (const f of tests(testDir)) out[groupOf(readFileSync(join(testDir, f), "utf8"))].push(`test/${f}`);
  for (const g of GROUP_FOLDERS) for (const f of tests(join(testDir, g))) out[g].push(`test/${g}/${f}`);
  return out;
}
