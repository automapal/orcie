// The real cloud client is built on every install (no test login): before the owner registers it never calls the cloud,
// not even for the key list, at start-up or on the 5-minute refresh; once registered it fetches only from the pinned
// address, and a cloud that can't be reached leaves the server running.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { CLOUD_URL, RELAY_URL } from "../../src/adapters/cloud-client.js";
import { cloudWiring, startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { localCloudCerts, parseLocalCloud } from "../../src/adapters/local-cloud.js";
import { generateKeyPairSync } from "node:crypto";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; vi.restoreAllMocks(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("the real cloud client on an install", () => {
  it("makes no outbound call until registered, then fetches keys only from the pinned cloud; the cloud down changes nothing", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-cloudwire-"));
    const realFetch = globalThis.fetch;
    const out: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return realFetch(input, init);
      out.push(url);
      throw new Error("offline");
    }) as typeof fetch);
    const ticks: Array<() => void> = [];
    const realSetInterval = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 5 * 60_000) ticks.push(fn);
      return realSetInterval(fn, ms, ...rest);
    }) as typeof setInterval);

    srv = await startServer({ port: 0, dataDir: dir });
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) t(); // past 5 minutes
    await new Promise((r) => setTimeout(r, 50));
    expect(out).toEqual([]); // not registered: nothing went out

    const store = openSqliteCloud(dir);
    store.setRegistration({ instanceId: "inst_1", registeredAt: "2026-12-06T00:00:00Z" });
    store.close();
    for (const t of ticks) t();
    await new Promise((r) => setTimeout(r, 50));
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((u) => u === `${CLOUD_URL}/api/v1/keys`)).toBe(true); // only the pinned cloud, only the key list
    expect((await realFetch(`${srv.url}/api/health`)).status).toBe(200); // the cloud down: still running
  });
});

/** Every startServer option production (main.ts) leaves unset, with why. A new option that only tests pass fails the test
 *  below until it is added here on purpose (QA's audit; the cloud client and the relay were both missed this way). */
const UNSET_IN_PRODUCTION: Record<string, string> = {
  passwordSecondFactor: "D109 option B: a password-only member needs no second factor, so production leaves it off; D115 co-owners will switch it on",
  defaultAgent: "HR comes from hrProviderId (ORCIE_HR=1, set by `orcie up`); this older way to seed an agent is for tests",
  vaultFill: "tests only: vault_fill on or off, whatever VAULT_FILL_ENABLED says (stays off until QA's four rules are in)",
  hostTmux: "tests only: a fake tmux session list for the link endpoints; main uses the host wiring's own tmux",
  hostResources: "defaults to this machine's own CPUs and memory",
  sessionIdleMs: "defaults to 14 days (spec 04)",
  sessionMaxMs: "defaults to 30 days (spec 04)",
  passwordLogN: "tests only: a lower scrypt cost (logN) so password tests stay fast under load; production uses the default cost",
  relay: "cloudWiring resolves an install's relay to RELAY_URL",
  serverKeyPath: "defaults to the platform's config folder",
  roomPostResendMs: "tests only: D128, when the same room.post is sent again while pending",
  sharedAgentAnswerWaitMs: "tests only: C3, how long GET /api/peers/:id/agents waits for agents.listed (default 3 s)",
  clientAddressHeader: "only read with a fixed ORCIE_PUBLIC_HOST; defaults to CF-Connecting-IP",
  googleIdp: "test injection; production uses Google",
  googleKeys: "test injection; production fetches Google's keys from its fixed JWKS address (openGoogleKeys)",
  connectorResolve: "test injection (#229); production resolves each call with dns.lookup, then pins the checked IP",
  connectorSend: "test injection (#229); production sends over https to the pinned IP (pinnedRequest)",
  diskCheckFirstMs: "tests only (#1470) [automapal-orcie-be-2]: when the first look at the agents' disks comes after start (default 60 s)",
  containerStopDeadlineMs: "tests only (#351) [automapal-orcie-be-2]: how long stop() waits for the agent containers (default CONTAINER_STOP_DEADLINE_MS, 20 s)",
  idp: "test injection; production checks email-account tokens against the pinned or configured Identity Platform project (createIdpChecker), none when unset",
  testCloudKeep: "tests only: the in-process cloud's state across a restart; production has no in-process cloud",
  cloudSignIn: "test injection; production builds the real client with the pinned root (cloudWiring)",
  fakeScript: "test injection; works only with test login",
  gitlabFetch: "test injection (#1017, [automapal-orcie-be-3]): a fake GitLab for the D73 token check; production uses the global fetch",
  pluginHooks: "#1440 slice 5 [automapal-orcie-be-2]: tests only; production derives the hooks from `plugins` (domain/plugin-supervisor-hooks.ts)",
  pluginOrcieKeys: "#1440 [automapal-orcie-be-2]: tests pass their own publisher key; production has no Orcie publisher key yet (plugin-host.md §8), so no package reads \"verified\"",
  pluginStoreIndex: "#1538 [automapal-orcie-be]: tests pass an in-memory fetch and key; production reads ORCIE_PLUGIN_STORE_URL/ORCIE_PLUGIN_STORE_KEY in pluginStoreConfig, and with neither it falls back to the pinned official key STORE_DEFAULT_KEY",
  restricted: "C3/C4: set by the peer DM store once C3 lands; tests set it to exercise the router's restricted turn",
  peerTimers: "default on",
  notificationChannels: "#1444 [automapal-orcie-be]: outside channels plug in here; production has only the built-in inbox channel until one is added",
  pendingSweepMs: "test-only: retry sweep period (default 30 s)",
  accountFlowTtlMs: "#474: default 20 minutes; tests shorten it to exercise the pending sign-in drop",
  localResolve: "#558: test injection; production resolves the local endpoint host with the system resolver (and pins the answer)",
  pairing: "test injection; production builds the real store inside startServer (sqlite record, signed mailbox client)",
  nameHeld: "test injection; production rechecks the cloud name statement inside startServer",
  hostSessions: "D114: tests only; the server builds the sessions itself from hostAgents",
  hostHome: "D114: tests only; production uses this process's home folder",
  hostOs: "Windows audit m2: tests only; production uses this process's platform",
  hostTunnel: "D114: tests only; the server builds the tunnel itself from hostAgents",
  enforceDailyLimits: "#421: tests only; production reads ORCIE_DAILY_LIMITS=1 (off by default for now)",
  sharedAgents: "C3: tests only; production reads ORCIE_SHARED_AGENTS=1 (off by default)",
  skillsConfigDir: "#642: tests only; production reads CLAUDE_CONFIG_DIR, else ~/.claude",
  mcpClaudeJson: "#642 slice 2 [automapal-orcie-be-3]: tests only; production reads claudeJsonPath() (CLAUDE_CONFIG_DIR/.claude.json, else ~/.claude.json)",
  mcpFetch: "#642 slice 2 [automapal-orcie-be-3]: tests only (a fake remote connector); production uses the global fetch",
  mcpResolve: "#1364 slice 3 [automapal-orcie-be-2]: tests only (a fake DNS answer); production resolves with dns.lookup (all addresses)",
  mcpTls: "#1364 slice 3 [automapal-orcie-be-2]: tests only (a self-signed test server); production checks certificates normally",
  instanceTlsDir: "D97(a): tests only; production keeps the instance TLS key and certificate beside the server key",
  instanceCerts: "D97(a) slice 3: off by default; ORCIE_INSTANCE_CERTS=1 turns on the instance ordering its own certificate",
  browserAvailable: "defaults to BROWSER_AVAILABLE (on)",
  browserReadyMs: "defaults to 20 s",
  clock: "test injection; production uses the system clock (test login adds only the /api/test/clock offset)",
  pluginStoreInstall: "#1538 step 2 [automapal-orcie-be-4]: tests only; production leaves it unset and install takes the server's own store index and download (PR 1574 [automapal-orcie-be])",
  credentials: "defaults to the file store in the data folder (openFileCredentials), the same one main.ts gives the providers",
};

/**
 * The options main.ts actually passes to startServer: the top-level keys of the call's object, following spreads (`...(c ? {..} : {})`,
 * `...(real ?? {})`) into object literals and `real = {..}` assignments. Parsed, not word-searched, so a name in a comment or a
 * nested key (peer.host) does not count as set (QA).
 */
function optionsMainPasses(): Set<string> {
  const text = readFileSync(new URL("../../src/main.ts", import.meta.url), "utf8");
  const file = ts.createSourceFile("main.ts", text, ts.ScriptTarget.Latest, true);
  const assigned = new Map<string, ts.Expression[]>();
  let call: ts.CallExpression | undefined;
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) assigned.set(n.left.text, [...(assigned.get(n.left.text) ?? []), n.right]);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "startServer") call = n;
    ts.forEachChild(n, visit);
  };
  visit(file);
  const keys = new Set<string>();
  const collect = (e: ts.Expression): void => {
    if (ts.isParenthesizedExpression(e)) return collect(e.expression);
    if (ts.isConditionalExpression(e)) { collect(e.whenTrue); collect(e.whenFalse); return; }
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken || e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) { collect(e.left); collect(e.right); return; }
    if (ts.isIdentifier(e)) { const rs = assigned.get(e.text); if (!rs) throw new Error(`main.ts spreads ${e.text}, which this test cannot follow`); rs.forEach(collect); return; }
    if (!ts.isObjectLiteralExpression(e)) throw new Error(`main.ts passes something this test cannot follow: ${e.getText(file).slice(0, 60)}`);
    for (const p of e.properties) {
      if (ts.isSpreadAssignment(p)) collect(p.expression);
      else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) keys.add(p.name.text);
      else throw new Error(`main.ts passes a computed option this test cannot follow: ${p.getText(file).slice(0, 60)}`);
    }
  };
  if (!call || call.arguments.length !== 1) throw new Error("no single-argument startServer call in main.ts");
  collect(call.arguments[0]!);
  return keys;
}

describe("what an install resolves to (D76: options only tests pass must not be missing in production)", () => {
  it("main.ts passes no cloud client and no relay, so an install gets the pinned root, RELAY_URL and its own peer key", () => {
    const main = readFileSync(new URL("../../src/main.ts", import.meta.url), "utf8");
    const call = main.slice(main.indexOf("await startServer({"), main.indexOf("});", main.indexOf("await startServer({")));
    expect(call).not.toMatch(/\bcloudSignIn\b/);
    expect(call).not.toMatch(/\brelay\b/);
    expect(call).toMatch(/testLogin: env\["ORCIE_TEST_LOGIN"\] === "1"/);
    expect(cloudWiring({ testLogin: false })).toEqual({ root: "pinned", relay: { url: RELAY_URL }, peerKey: "data_dir" });
    expect(RELAY_URL).toMatch(/^https:\/\/[a-z0-9.-]+\.orcie\.automapal\.com$/);
  });
  it("every option main.ts leaves unset is listed on purpose, and nothing listed is set", () => {
    const src = readFileSync(new URL("../../src/adapters/http/server.ts", import.meta.url), "utf8");
    const from = src.indexOf("export interface ServerOptions {");
    const block = src.slice(from, src.indexOf("\n}\n", from));
    const fields = [...block.matchAll(/^  readonly (\w+)\??:/gm)].map((m) => m[1]!);
    expect(fields.length).toBeGreaterThan(30);
    const passed = optionsMainPasses();
    expect([...passed].filter((k) => !fields.includes(k))).toEqual([]); // the parse found real options, nothing else
    expect(passed).toContain("providers"); // from `real = { .. }`, followed through `...(real ?? {})`
    const unset = fields.filter((f) => !passed.has(f)).sort();
    expect(unset).toEqual(Object.keys(UNSET_IN_PRODUCTION).sort());
  });
  it("test login keeps the in-process cloud and no relay unless a test passes one; an injected client is only a constructor option", () => {
    expect(cloudWiring({ testLogin: true })).toEqual({ root: "test", peerKey: "data_dir" });
    expect(cloudWiring({ testLogin: true, relay: { url: "http://127.0.0.1:1" } })).toMatchObject({ root: "test", relay: { url: "http://127.0.0.1:1" } });
  });
});

// D101 gate e2e (owner #98, o3): ORCIE_TEST_LOCAL_CLOUD points an instance at a cloud and relay the test runs. It must never
// take effect on an install: refused without test login at parse and in cloudWiring; main.ts's start-up refusal is checked on
// the built server in packages/e2e (d101-local-cloud.spec.ts).
describe("ORCIE_TEST_LOCAL_CLOUD (D101 gate e2e)", () => {
  const root = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x as string;
  const raw = JSON.stringify({ cloud: "http://127.0.0.1:4100", root, relay: "http://127.0.0.1:4101", googleCerts: "http://127.0.0.1:4102/certs" });
  it("is refused without test login: at parse, and in cloudWiring", () => {
    expect(() => parseLocalCloud(raw, false)).toThrow(/needs ORCIE_TEST_LOGIN=1/);
    const lc = parseLocalCloud(raw, true)!;
    expect(() => cloudWiring({ testLogin: false, localCloud: lc })).toThrow(/needs test login/);
    expect(cloudWiring({ testLogin: true, localCloud: lc })).toEqual({ root: "local", relay: { url: "http://127.0.0.1:4101", tunnelHost: new URL(RELAY_URL).host }, peerKey: "data_dir" });
  });
  it("takes only loopback http addresses and a well-formed root", () => {
    const bad = (o: Record<string, unknown>) => () => parseLocalCloud(JSON.stringify({ ...JSON.parse(raw), ...o }), true);
    expect(bad({ cloud: "https://orcie.automapal.com" })).toThrow(/cloud/);
    expect(bad({ cloud: "http://10.0.0.1:4100" })).toThrow(/cloud/);
    expect(bad({ relay: "http://127.0.0.1:4101/x" })).toThrow(/relay/);
    expect(bad({ googleCerts: "http://evil.example/certs" })).toThrow(/googleCerts/);
    expect(bad({ root: "short" })).toThrow(/root/);
    expect(() => parseLocalCloud("{", true)).toThrow(/JSON/);
    expect(parseLocalCloud(undefined, false)).toBeUndefined();
  });
  it("D97(a): an https relay comes only with a CA, the CA only with an https relay, and the CA reaches the relay wiring and nothing else", () => {
    const ca = "-----BEGIN CERTIFICATE-----\nMIIBkTCB+wIJAKHBfpegPjMCMA0GCSqGSIb3DQEBCwUAMBQxEjAQBgNVBAMMCXRl\n-----END CERTIFICATE-----\n";
    const tls = (o: Record<string, unknown>) => () => parseLocalCloud(JSON.stringify({ ...JSON.parse(raw), ...o }), true);
    expect(tls({ relay: "https://127.0.0.1:4101" })).toThrow(/only together with relayCa/);
    expect(tls({ relayCa: ca })).toThrow(/only together with relayCa/);
    expect(tls({ relay: "https://127.0.0.1:4101", relayCa: "not a certificate" })).toThrow(/PEM certificate/);
    expect(tls({ relay: "https://127.0.0.1:4101", relayCa: 5 })).toThrow(/PEM certificate/);
    expect(tls({ cloud: "https://127.0.0.1:4100" })).toThrow(/cloud/);
    expect(tls({ googleCerts: "https://127.0.0.1:4102/certs" })).toThrow(/googleCerts/);
    const lc = tls({ relay: "https://127.0.0.1:4101", relayCa: ca })()!;
    expect([lc.relay, lc.relayCa]).toEqual(["https://127.0.0.1:4101", ca]);
    expect(() => parseLocalCloud(JSON.stringify({ ...JSON.parse(raw), relay: "https://127.0.0.1:4101", relayCa: ca }), false)).toThrow(/needs ORCIE_TEST_LOGIN=1/);
    expect(cloudWiring({ testLogin: true, localCloud: lc }).relay).toEqual({ url: "https://127.0.0.1:4101", tunnelHost: new URL(RELAY_URL).host, ca });
    expect(() => cloudWiring({ testLogin: false, localCloud: lc })).toThrow(/needs test login/);
  });
  it("the Google key fetch reads only Google's key list from it; any other address is refused", async () => {
    const certs = localCloudCerts(parseLocalCloud(raw, true)!);
    await expect(certs("https://oauth2.googleapis.com/token")).rejects.toThrow(/only the Google key list/);
    await expect(certs("http://127.0.0.1:4102/certs")).rejects.toThrow(/only the Google key list/);
  });
});
