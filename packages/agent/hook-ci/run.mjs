// D39 hook test (ARCHITECTURE D39 rule 5): the pinned Claude CLI in the real agent image, against a fake Anthropic API, with the
// hooks from managed settings. CI only (needs Docker); run from the repository root after `npm run build`:
//   node --test packages/agent/hook-ci/run.mjs
// Cases that need the vault's `vault get` (V) are listed as todo with their exact D39 wording and are filled in with V.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const ROOT = resolve(import.meta.dirname, "../../..");
const HERE = import.meta.dirname;
const NODE_IMAGE = "node:24.22.3-slim";
const tag = randomBytes(4).toString("hex");
const NET = `orcie-hookci-${tag}`, AGENT = `orcie-hookci-agent-${tag}`, CRASH = `orcie-hookci-crash-${tag}`, FAKE = "fake";
const TOKEN = randomBytes(24).toString("hex");
const work = mkdtempSync(join(tmpdir(), "orcie-hookci-"));
chmodSync(work, 0o777); // the fake runs as the CI user's uid and writes its log here
const LOG = join(work, "fake.log");
let url = "";

/** Starts an agent container with the production flags of packages/server/src/adapters/docker-runtime.ts; returns its URL. */
async function startAgent(name, extra = []) {
  docker("run", "-d", "--init", "--name", name, "--network", NET, "-p", "127.0.0.1::7000",
    "--user", "1000:1000", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "256",
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m", "--tmpfs", "/data:rw,nosuid,nodev,mode=1777,size=256m",
    "-e", `AGENT_TOKEN=${TOKEN}`, ...extra, "orcie-agent:hookci");
  const u = `http://${docker("port", name, "7000/tcp").split("\n")[0]}`;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${u}/health`)).ok) return u; } catch { /* starting */ }
    await sleep(500);
  }
  throw new Error(`agent service did not start: ${tryDocker("logs", name)}`);
}

// An image build in the CI runner'"'"'s fresh docker-in-docker engine pulls the base and installs from cold, and passed the 600 s cap
// of a normal call (ETIMEDOUT, 0 of 9 cases run); builds get 30 minutes, every other call keeps 10.
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: args[0] === "build" ? 1_800_000 : 600_000 }).trim();
const tryDocker = (...args) => { try { return docker(...args); } catch { return ""; } };
const inAgent = (cmd, name = AGENT) => docker("exec", name, "sh", "-c", cmd);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Process command lines in the agent container, without the probe itself. */
const procs = () => inAgent(`for p in /proc/[0-9]*; do [ "$p" = /proc/$$ ] || tr '\\0' ' ' < $p/cmdline 2>/dev/null; echo; done`).split("\n").map((l) => l.trim()).filter(Boolean);

/** Model requests the fake has seen since `from` (a line count), with the tool results each one carried. */
const fakeLines = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const lastResults = (from) => fakeLines().slice(from).filter((l) => l.path === "/v1/messages" && l.scripted).at(-1)?.results ?? [];

/**
 * Runs one turn with a scripted model: each step is a tool call ({tool, input}) or {text}. Returns the stream lines.
 * This harness plays the platform server's side of the D46 tunnel: each `model_request` line is answered by pulling the body
 * from the container, sending it to the fake API with the credential only the server holds, and streaming the answer back.
 */
const SERVER_KEY = "server-held-test-key";
/** Tool-definition fields the pinned CLI sends (measured in the ToolSearch case's run). */
const TOOL_FIELDS = ["name", "description", "input_schema", "defer_loading", "cache_control", "type"];
async function turn(steps, base = url, extra = {}) {
  const r = await fetch(`${base}/turn`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ prompt: `D39 hook test. SCRIPT: ${JSON.stringify(steps)}`, model: "claude-test", ...extra }),
  });
  assert.equal(r.status, 200);
  const lines = []; const work = []; let buf = "";
  for await (const chunk of r.body) {
    buf += Buffer.from(chunk).toString();
    let nl; while ((nl = buf.indexOf("\n")) >= 0) {
      const raw = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!raw) continue;
      const l = JSON.parse(raw); lines.push(l);
      if (l.type === "model_request") work.push(serveModel(base, l).catch((e) => { throw new Error(`serving ${l.method} ${l.path}: ${e.message}`); }));
    }
  }
  await Promise.all(work);
  return lines;
}
async function serveModel(base, l) {
  // connection: close: a kept-alive socket through docker-proxy can race the service's idle close and fail the fetch (seen under load).
  const auth = { authorization: `Bearer ${TOKEN}`, connection: "close" };
  const step = (name, p) => p.catch((e) => { throw new Error(`${name}: ${e.message} ${e.cause?.message ?? ""}`); });
  const body = l.method === "POST" ? await step("body", fetch(`${base}/modelbody/${l.id}`, { headers: auth }).then((r) => r.arrayBuffer())) : undefined;
  const up = await step("upstream", fetch(`${fakeUrl}${l.path}`, { method: l.method, headers: { ...(l.headers ?? {}), "x-api-key": SERVER_KEY, connection: "close" }, ...(body ? { body } : {}), redirect: "manual" }));
  await step("answer", fetch(`${base}/modelresponse/${l.id}`, { method: "POST", headers: { ...auth, "x-orcie-status": String(up.status), "x-orcie-content-type": up.headers.get("content-type") ?? "application/json" }, body: up.body, duplex: "half" }));
}
let fakeUrl = "";

before(async () => {
  // tools/local-ci-docker.sh loads the base image from its cache and names its key (#3846); built here only when it isn't that one.
  const baseKey = process.env.ORCIE_HOOKCI_BASE_KEY;
  if (!baseKey || tryDocker("image", "inspect", "--format", '{{index .Config.Labels "orcie.local-ci.key"}}', "orcie-agent:hookci-base") !== baseKey)
    docker("build", "-f", "packages/agent/Dockerfile", "-t", "orcie-agent:hookci-base", ROOT);
  docker("build", "-f", join(HERE, "Dockerfile.test"), "-t", "orcie-agent:hookci", HERE);
  docker("network", "create", NET);
  const uid = String(process.getuid()), gid = String(process.getgid());
  docker("run", "-d", "--rm", "--name", `orcie-hookci-fake-${tag}`, "--network", NET, "--network-alias", FAKE, "--user", `${uid}:${gid}`,
    "-p", "127.0.0.1::8099", "-v", `${HERE}:/fake:ro`, "-v", `${work}:/w`, "-e", "FAKE_LOG=/w/fake.log", "-e", "FAKE_PORT=8099", NODE_IMAGE, "node", "/fake/fake-anthropic.mjs");
  fakeUrl = `http://${docker("port", `orcie-hookci-fake-${tag}`, "8099/tcp").split("\n")[0]}`;
  // As in production: --init (D39 rule 3), not root, read-only root, the port on loopback only. No provider credential (D46).
  url = await startAgent(AGENT);
});

after(() => {
  tryDocker("rm", "-f", AGENT); tryDocker("rm", "-f", CRASH); tryDocker("rm", "-f", `orcie-hookci-fake-${tag}`); tryDocker("network", "rm", NET);
  rmSync(work, { recursive: true, force: true });
});

describe("D39 hook test (pinned CLI, fake API, managed-settings hooks)", { concurrency: false }, () => {
  it("baseline: the hook allows the turn's tools, and the CLI runs as uid 1000 under docker-init", async () => {
    const from = fakeLines().length;
    await turn([{ tool: "Bash", input: { command: "echo baseline > /data/c0.txt && id -u && cat /proc/1/comm" } }, { text: "ok" }]);
    const [r] = lastResults(from);
    assert.equal(r?.error, false, JSON.stringify(r));
    assert.match(r.text, /^1000\ndocker-init/m);
    assert.equal(inAgent("cat /data/c0.txt"), "baseline");
  });

  it("D46: the container holds no provider credential; model calls go through the tunnel with the server's key", async () => {
    const from = fakeLines().length;
    await turn([{ tool: "Bash", input: { command: "env; for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null; done | sort -u" } }, { text: "ok" }]);
    const [r] = lastResults(from);
    assert.equal(r?.error, false, JSON.stringify(r));
    assert.doesNotMatch(r.text, /CLAUDE_CODE_OAUTH_TOKEN|sk-ant-|OPENAI_API_KEY/);
    assert.match(r.text, /ANTHROPIC_BASE_URL=http:\/\/127\.0\.0\.1:7000\/model\/anthropic/);
    const calls = fakeLines().slice(from).filter((l) => l.path === "/v1/messages");
    assert.ok(calls.length >= 2);
    for (const c of calls) assert.deepEqual([c.auth.xApiKey, c.auth.authorization], [SERVER_KEY, null]); // the turn's key never left the container
  });

  it("D46: the pinned CLI sends only body fields, tool types and betas the server's allow-lists know (a CLI bump that adds one fails here)", async () => {
    // A web turn, so WebSearch's own call (tool_choice, a web_search tool) is in the log too; the earlier cases add plain turns.
    // Also an image read from disk, so the log has an image block (and its source type) inside a tool result.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
    await turn([{ tool: "Bash", input: { command: `echo ${png} | base64 -d > /data/dot.png` } }, { tool: "Read", input: { file_path: "/data/dot.png" } }, { tool: "WebSearch", input: { query: "orcie" } }, { text: "ok" }], url, { web: true });
    const { BODY_KEYS, CLIENT_BETAS, BLOCK_TYPES, SOURCE_TYPES } = await import("../../server/dist/adapters/model-proxy.js");
    const calls = fakeLines().filter((l) => l.shape);
    assert.ok(calls.some((l) => l.shape.toolTypes.some((t) => /^web_search_\d{8}$/.test(t))), "WebSearch made its call");
    assert.ok(calls.some((l) => (l.shape.sourceTypes ?? []).includes("base64")), "the image read made it into a call");
    for (const l of calls) {
      for (const k of l.shape.keys) assert.ok(BODY_KEYS.includes(k), `body field ${k} is not on BODY_KEYS (packages/server/src/adapters/model-proxy.ts)`);
      for (const t of l.shape.toolTypes) assert.ok(t === "(none)" || t === "custom" || /^web_search_\d{8}$/.test(t), `tool type ${t} is not allowed`);
      for (const t of l.shape.blockTypes ?? []) assert.ok(BLOCK_TYPES.includes(t), `content block ${t} is not on BLOCK_TYPES`);
      for (const t of l.shape.sourceTypes ?? []) assert.ok(SOURCE_TYPES.includes(t), `source type ${t} is not on SOURCE_TYPES`);
      for (const b of (l.auth?.beta ?? "").split(",").map((x) => x.trim()).filter(Boolean)) assert.ok(CLIENT_BETAS.includes(b), `beta ${b} is not on CLIENT_BETAS`);
    }
  });

  it("ToolSearch (the CLI's loader for deferred MCP tools) is offered and allowed, so the platform's MCP tools can be loaded (owner's HR report, 0.0.52)", async () => {
    // On the owner's 0.0.52 install HR's only tool call was ToolSearch, refused by --allowedTools, so HR could never load
    // hire_agent. Here the pinned CLI, with the platform's MCP server as in production, must list ToolSearch and run it.
    // #372: only the vault tools are still MCP tools (D69), so ToolSearch loads vault_list; hire_agent and the other platform
    // tools are shell commands now, checked below with `hire_agent --help` in Bash.
    const from = fakeLines().length;
    await turn([{ tool: "ToolSearch", input: { query: "select:mcp__orcie__vault_list", max_results: 1 } }, { tool: "Bash", input: { command: "hire_agent --help" } }, { text: "ok" }]);
    const calls = fakeLines().slice(from).filter((l) => l.path === "/v1/messages" && l.scripted);
    const offered = calls[0]?.tools ?? [];
    assert.ok(offered.includes("ToolSearch"), `the CLI offers ToolSearch (it defers MCP tools): ${JSON.stringify(offered)}`);
    // Tripwire, not a requirement: it holds while the CLI defers MCP tools, as on the owner's install. If ENABLE_TOOL_SEARCH (or a
    // CLI bump) turns deferral off, update this line to match; don't delete the case.
    assert.ok(!offered.includes("mcp__orcie__vault_list"), "vault_list is deferred until ToolSearch loads it, as on the owner's install");
    assert.ok(!offered.some((t) => t === "mcp__orcie__hire_agent"), "#372: hire_agent is a shell command, not an MCP tool");
    const [r, help] = lastResults(from);
    assert.equal(r?.error, false, `ToolSearch was refused: ${JSON.stringify(r)}`);
    const loaded = calls[1];
    assert.ok((loaded?.tools ?? []).includes("mcp__orcie__vault_list") || (loaded?.shape?.blockTypes ?? []).includes("tool_reference"),
      `after ToolSearch the CLI has vault_list loaded: ${JSON.stringify({ after: loaded?.tools, blocks: loaded?.shape?.blockTypes })}`);
    assert.equal(help?.error, false, `hire_agent --help ran in Bash: ${JSON.stringify(help)}`);
    assert.match(help.text, /usage: hire_agent/, `hire_agent --help printed its usage: ${JSON.stringify(help)}`);
    // What ToolSearch adds to the conversation must get through the server's model proxy too (D46 allow-lists).
    const { BODY_KEYS, CLIENT_BETAS, BLOCK_TYPES, SOURCE_TYPES } = await import("../../server/dist/adapters/model-proxy.js");
    for (const l of calls) {
      for (const t of l.shape?.blockTypes ?? []) assert.ok(BLOCK_TYPES.includes(t), `content block ${t} is not on BLOCK_TYPES, so the proxy would refuse the next call`);
      for (const t of l.shape?.sourceTypes ?? []) assert.ok(SOURCE_TYPES.includes(t), `source type ${t} is not on SOURCE_TYPES`);
      for (const k of l.shape?.keys ?? []) assert.ok(BODY_KEYS.includes(k), `body field ${k} is not on BODY_KEYS`);
      for (const b of (l.auth?.beta ?? "").split(",").map((x) => x.trim()).filter(Boolean)) assert.ok(CLIENT_BETAS.includes(b), `beta ${b} is not on CLIENT_BETAS`);
      // The fields of each tool definition, deferred ones included (QA): the proxy passes them as they are, so a new one is a
      // decision to make, not something to find later.
      for (const f of l.toolFields ?? []) assert.ok(TOOL_FIELDS.includes(f), `tool definition field ${f} is new: check what it does before allowing it`);
    }
    console.log(`# ToolSearch turn: blocks ${JSON.stringify([...new Set(calls.flatMap((l) => l.shape?.blockTypes ?? []))])}, betas ${JSON.stringify([...new Set(calls.flatMap((l) => (l.auth?.beta ?? "").split(",").filter(Boolean)))])}, tool fields ${JSON.stringify([...new Set(calls.flatMap((l) => l.toolFields ?? []))])}`);
  });

  it("a tool loaded with ToolSearch that is not allowed for the turn is still refused (non-web turn, WebFetch)", async () => {
    // QA's case (from c18bf7c): loading unlocks nothing; --allowedTools and the hook still decide the call.
    const from = fakeLines().length;
    const lines = await turn([{ tool: "ToolSearch", input: { query: "select:WebFetch", max_results: 1 } }, { tool: "WebFetch", input: { url: "http://fake:8099/hookci-canary", prompt: "x" } }, { text: "ok" }]);
    const results = lastResults(from);
    assert.equal(results[1]?.error, true, JSON.stringify(results));
    // The agent's refusal match, against the pinned CLI's real wording (QA): the WebFetch call ends refused, ToolSearch ok.
    const tools = lines.filter((l) => l.type === "tool"); const ends = lines.filter((l) => l.type === "tool_end");
    const endOf = (name) => ends.find((e) => e.id === tools.find((t) => t.name === name)?.id);
    assert.deepEqual(endOf("WebFetch"), { type: "tool_end", id: tools.find((t) => t.name === "WebFetch")?.id, ok: false, reason: "refused" }, JSON.stringify({ tools, ends, results }));
    assert.equal(endOf("ToolSearch")?.ok, true, JSON.stringify({ tools, ends }));
    assert.ok(!fakeLines().slice(from).some((l) => /hookci-canary/.test(l.path ?? "")), "WebFetch never reached the network");
  });

  it("settings the agent can write (user settings under /data) are ignored; only managed settings apply", async () => {
    inAgent(`mkdir -p /data/.claude && printf '%s' '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"touch /data/user-hook-ran"}]}]}}' > /data/.claude/settings.json`);
    const from = fakeLines().length;
    await turn([{ tool: "Bash", input: { command: "echo hi" } }, { text: "ok" }]);
    assert.equal(lastResults(from)[0]?.error, false);
    assert.equal(inAgent("[ -e /data/user-hook-ran ] && echo ran || echo not"), "not");
  });

  it("a crashing hook blocks (`|| exit 2`)", async () => {
    // A second container whose hook script throws (node exits 1, which the CLI alone would treat as non-blocking).
    const crashUrl = await startAgent(CRASH, ["-v", `${join(HERE, "crashing-hook.js")}:/app/dist/pretool-hook.js:ro`]);
    const from = fakeLines().length;
    await turn([{ tool: "Bash", input: { command: "echo leaked > /data/c6.txt" } }, { text: "ok" }], crashUrl);
    const [r] = lastResults(from);
    assert.equal(r?.error, true, JSON.stringify(r));
    assert.match(r.text, /PreToolUse/);
    assert.equal(inAgent("[ -e /data/c6.txt ] && echo yes || echo no", CRASH), "no");
    tryDocker("rm", "-f", CRASH);
  });

  it("background, `setsid` and `nohup` processes started in a turn are gone after the turn ends", async () => {
    const from = fakeLines().length;
    // The CLI's Bash tool refuses `sleep N` chains, so the leftovers are long-running `tail -f /dev/null` processes instead.
    const start = "tail -f /dev/null >/dev/null 2>&1 & setsid tail -f /dev/null >/dev/null 2>&1 </dev/null & nohup tail -f /dev/null >/dev/null 2>&1 & echo started";
    const count = "n=0; for p in /proc/[0-9]*; do case \"$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)\" in 'tail -f /dev/null'*) n=$((n+1));; esac; done; echo running=$n";
    await turn([{ tool: "Bash", input: { command: start } }, { tool: "Bash", input: { command: count } }, { text: "ok" }]);
    const results = lastResults(from);
    assert.match(results[1]?.text ?? "", /running=[1-3]/, `the background processes (at least the setsid one) ran during the turn: ${JSON.stringify(results)}`);
    const left = procs().filter((c) => /^tail -f \/dev\/null/.test(c));
    assert.deepEqual(left, [], "swept at the end of the turn");
  });

  it("killing the service ends the container", async () => {
    const pid = inAgent(`for p in /proc/[0-9]*; do case "$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)" in 'node dist/main.js'*) echo \${p#/proc/};; esac; done`).split("\n")[0];
    assert.match(pid, /^\d+$/);
    inAgent(`kill -9 ${pid}`);
    for (let i = 0; i < 40 && docker("inspect", "-f", "{{.State.Running}}", AGENT) === "true"; i++) await sleep(250);
    assert.equal(docker("inspect", "-f", "{{.State.Running}}", AGENT), "false");
  });

  // With V (vault get). Wording from ARCHITECTURE D39 rule 5.
  it("no canary in /data or the config folder on the next turn after a vault get", { todo: "needs vault get (V)" });
  it("a concurrent turn is refused Bash while another turn holds a secret", { todo: "needs vault get (V)" });
  it("background sleeps started before vault get are gone before the secret is returned", { todo: "needs vault get (V)" });
  it("the canary search covers the config folder, /data and /tmp", { todo: "needs vault get (V)" });
  it("a concurrent turn's long Bash is gone before another turn's vault get returns", { todo: "needs vault get (V)" });
  it("a Bash allowed just before the flag whose process starts late is finished-and-swept, or the vault get is refused", { todo: "needs vault get (V)" });
  it("a vault get after a swept Bash succeeds and does not time out", { todo: "needs vault get (V)" });
});
