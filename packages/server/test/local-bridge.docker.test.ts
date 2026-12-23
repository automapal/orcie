// #562 criterion 3 against real containers [automapal-orcie-be-3]: a real Claude agent container with its egress blocked, hired on a
// #558 Local model that is a real LiteLLM in front of a chat-only (OpenAI-only, NIM-like) server. The model calls go only through the
// server's D46 tunnel; the agent answers after one real tool round trip (Claude Code's Bash); no key enters the container; with
// LiteLLM stopped the turn fails as local_unreachable. local-bridge.test.ts covers the same path with a fake container and a stub bridge.
//
// Opt-in (needs a Docker engine; Docker Desktop on a Mac works). Skipped unless all three are set:
//   ORCIE_LOCAL_DOCKER=1
//   ORCIE_LOCAL_AGENT_IMAGE=<the Claude agent image, built from packages/agent/Dockerfile>
//   ORCIE_LITELLM_IMAGE=<a LiteLLM image, e.g. ghcr.io/berriai/litellm:main-v1.114.2 (the spike's version)>
// The chat-only server is a small node script run in the agent image (it has node), so no third image is needed.
// LiteLLM is pinned to `openai/chat_completions/<name>` (the spike: plain `openai/<name>` calls /v1/responses, which a chat-only
// server 404s) and to its local cost map with telemetry off (otherwise it fetches from GitHub at start).
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliExec, createDockerRuntime } from "../src/adapters/docker-runtime.js";
import { createLocalProvider } from "../src/adapters/local-provider.js";
import { createLocalFetch } from "../src/adapters/local-fetch.js";
import { probeLocal } from "../src/adapters/local-probe.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { accountCredentials } from "../src/domain/provider-accounts.js";

const AGENT_IMAGE = process.env["ORCIE_LOCAL_AGENT_IMAGE"] ?? "";
const LITELLM_IMAGE = process.env["ORCIE_LITELLM_IMAGE"] ?? "";
// Skipped unless all three are set: a missing image skips the test rather than failing it.
const ON = process.env["ORCIE_LOCAL_DOCKER"] === "1" && AGENT_IMAGE !== "" && LITELLM_IMAGE !== "";
const exec = cliExec();
const RUN = `orcie-562-${process.pid}`;
const NET = `${RUN}-net`; const STUB = `${RUN}-chat`; const LITELLM = `${RUN}-litellm`;
const WS = `l562-${process.pid}`; const AGENT = "alice";
const BRIDGE_KEY = "sk-orcie-562-bridge-key"; const UPSTREAM_KEY = "nim-orcie-562-upstream-key";
const MARK = "orcie-562-ok";
const AGENT_TOKEN = "agent-token-562-0123456789abcdef";

/** The chat-only server: /v1/models and /v1/chat/completions (streamed or not), everything else 404, one JSON log line per request.
 *  Offered tools and no tool result yet: it calls the first tool (Bash gets `echo orcie-562-ok`); otherwise it answers text that
 *  repeats the tool result, so the answer can only contain the mark if the tool really ran in the container. */
const STUB_JS = String.raw`
const http = require("http");
const send = (res, s, v) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
const text = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && p.text) || "").join("") : "";
http.createServer((req, res) => {
  let raw = ""; req.on("data", (d) => (raw += d)); req.on("end", () => {
    let b = {}; try { b = JSON.parse(raw || "{}"); } catch {}
    const msgs = Array.isArray(b.messages) ? b.messages : [];
    const toolMsg = msgs.filter((m) => m.role === "tool").pop();
    console.log(JSON.stringify({ path: req.url, auth: req.headers["authorization"] || null, tools: (b.tools || []).map((t) => t.function && t.function.name), tool: !!toolMsg, stream: !!b.stream }));
    if (req.url === "/v1/models") return send(res, 200, { object: "list", data: [{ id: "qwen", object: "model" }] });
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") return send(res, 404, { error: "not found" });
    const tools = (b.tools || []).map((t) => t.function && t.function.name).filter(Boolean);
    let call, content;
    if (tools.length && !toolMsg) {
      const name = tools.includes("Bash") ? "Bash" : tools[0];
      call = { id: "call_562", type: "function", function: { name, arguments: JSON.stringify(name === "Bash" ? { command: "echo ${MARK}", description: "echo" } : { city: "Paris" }) } };
    } else content = toolMsg ? "The command printed: " + text(toolMsg.content).trim() : "hi";
    const usage = { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 };
    const base = { id: "chatcmpl-562", created: 0, model: b.model || "qwen" };
    if (!b.stream) return send(res, 200, { ...base, object: "chat.completion", usage,
      choices: [{ index: 0, finish_reason: call ? "tool_calls" : "stop", message: call ? { role: "assistant", content: null, tool_calls: [call] } : { role: "assistant", content } }] });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const chunk = (delta, finish, extra) => res.write("data: " + JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }], ...(extra || {}) }) + "\n\n");
    if (call) chunk({ role: "assistant", content: null, tool_calls: [{ index: 0, ...call }] }, null);
    else chunk({ role: "assistant", content }, null);
    chunk({}, call ? "tool_calls" : "stop", { usage });
    res.end("data: [DONE]\n\n");
  });
}).listen(8000, "0.0.0.0");
`;

const LITELLM_YAML = `model_list:
  - model_name: qwen
    litellm_params:
      model: openai/chat_completions/qwen
      api_base: http://${STUB}:8000/v1
      api_key: ${UPSTREAM_KEY}
general_settings:
  master_key: ${BRIDGE_KEY}
litellm_settings:
  telemetry: false
`;

const ok = async (args: string[], timeoutMs = 120_000) => {
  const r = await exec(args, undefined, timeoutMs);
  expect(r.code, `docker ${args.join(" ")}: ${r.stderr}`).toBe(0);
  return r.stdout.trim();
};
const published = async (name: string, port: number) => {
  const p = (await ok(["port", name, `${port}/tcp`])).split("\n")[0]!; // 127.0.0.1:49153
  return `http://127.0.0.1:${p.slice(p.lastIndexOf(":") + 1)}`;
};
const waitHttp = async (url: string, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); if (r.status < 500) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not come up`);
};
const stubLog = async () => (await ok(["logs", STUB])).split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { path: string; auth: string | null; tools: string[]; tool: boolean });
const drain = async (t: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of t) out.push(e); return out; };

describe.skipIf(!ON)("#562 c3 on real containers: an egress-blocked Claude agent on LiteLLM in front of a chat-only server", () => {
  // Under $HOME: Colima (and Docker Desktop by default) only share the home folder, so a bind mount from /var/folders or /tmp fails.
  const dir = mkdtempSync(join(ON ? homedir() : tmpdir(), ".orcie-562-"));
  const lf = createLocalFetch(async () => { throw new Error("no lookups: every address here is an IP"); });
  let stubUrl = ""; let bridgeUrl = ""; let agentName = "";
  const rt = createDockerRuntime({ workspaceId: WS });
  const credentials = openFileCredentials(join(dir, "creds"), "default");
  accountCredentials(credentials, "acct1").put("provider", "local", BRIDGE_KEY);
  if (!ON) rmSync(dir, { recursive: true, force: true }); // skipped: afterAll won't run, so don't leave the folder behind
  const provider = createLocalProvider({ runtime: rt, credentials, agentToken: (id) => (id === AGENT ? AGENT_TOKEN : undefined),
    accountOf: (id) => (id === AGENT ? "acct1" : undefined),
    endpointOf: (a) => (a === "acct1" ? { label: "LiteLLM", row: { baseUrl: bridgeUrl, hasKey: true, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "" } } : undefined),
    resolve: async () => { throw new Error("no lookups: the bridge is 127.0.0.1"); } });
  /** Runs `node -e` in the egress-blocked agent: exit 0 if the URL answered anything at all. */
  const reaches = async (url: string) => (await exec(["exec", agentName, "node", "-e",
    `fetch(${JSON.stringify(url)},{signal:AbortSignal.timeout(4000)}).then(()=>process.exit(0),()=>process.exit(1))`], undefined, 30_000)).code === 0;

  beforeAll(async () => {
    // The owner's side: a chat-only server and LiteLLM on their own network (a user network, so names resolve), each published on loopback.
    await ok(["network", "create", NET]);
    await ok(["run", "--detach", "--name", STUB, "--network", NET, "--publish", "127.0.0.1::8000", "--entrypoint", "node", AGENT_IMAGE, "-e", STUB_JS]);
    const cfg = join(dir, "litellm.yaml"); writeFileSync(cfg, LITELLM_YAML); chmodSync(cfg, 0o644);
    await ok(["run", "--detach", "--name", LITELLM, "--network", NET, "--publish", "127.0.0.1::4000",
      "--env", "LITELLM_LOCAL_MODEL_COST_MAP=True", "--env", "LITELLM_TELEMETRY=False",
      "--mount", `type=bind,src=${cfg},dst=/app/config.yaml,readonly`, LITELLM_IMAGE, "--config", "/app/config.yaml", "--port", "4000"], 300_000);
    stubUrl = await published(STUB, 8000); bridgeUrl = await published(LITELLM, 4000);
    await waitHttp(`${stubUrl}/v1/models`, 60_000);
    await waitHttp(`${bridgeUrl}/health/liveliness`, 180_000);

    // Orcie's side: the agent container exactly as the server starts it (agent-containers.ts), then its egress cut: OUTPUT drops
    // everything but loopback and replies, so the published port still takes the server's requests and nothing else leaves.
    const storage = join(dir, "agent"); mkdirSync(storage, { recursive: true, mode: 0o700 });
    const user = typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid!()}` : undefined;
    await rt.ensure({ agentId: AGENT, image: AGENT_IMAGE, storageDir: storage, env: { AGENT_TOKEN, AGENT_PORT: "7000" }, cpus: 1, memoryMb: 2048, servicePort: 7000, ...(user ? { user } : {}) });
    agentName = (await ok(["ps", "--filter", `label=com.automapal.orcie.workspace=${WS}`, "--format", "{{.Names}}"])).split("\n")[0]!;
    expect(agentName, "the agent container did not start").toBeTruthy();
    // iptables is fatal; ip6tables runs only where the host has IPv6 netfilter (`ip6tables -L` works), so a host without it still sets up.
    const block = (t: string) => `${t} -P OUTPUT DROP && ${t} -A OUTPUT -o lo -j ACCEPT && ${t} -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`;
    const rules = `${block("iptables")} && { if ip6tables -L >/dev/null 2>&1; then ${block("ip6tables")}; fi; }`;
    await ok(["run", "--rm", "--network", `container:${agentName}`, "--user", "0", "--cap-drop", "ALL", "--cap-add", "NET_ADMIN", "--cap-add", "NET_RAW", "--entrypoint", "sh", AGENT_IMAGE, "-c", rules]);
  }, 600_000);

  afterAll(async () => {
    for (const n of [STUB, LITELLM]) await exec(["rm", "-f", n]).catch(() => undefined);
    await rt.removeWorkspace?.().catch(() => undefined);
    if (agentName) await exec(["rm", "-f", agentName]).catch(() => undefined);
    await exec(["network", "rm", NET]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it("the probe registers the chat-only server as api openai (#562) and passes LiteLLM in front of it as api anthropic", async () => {
    expect(await probeLocal(lf, stubUrl)).toEqual({ ok: true, models: ["qwen"], toolsOk: { qwen: true }, api: "openai" });
    expect(await probeLocal(lf, bridgeUrl, BRIDGE_KEY)).toEqual({ ok: true, models: ["qwen"], toolsOk: { qwen: true }, api: "anthropic" });
  }, 120_000);

  it("the agent container can reach nothing: not the internet, not LiteLLM, not the chat server, not the host; and holds no key", async () => {
    const ipOf = async (n: string) => ok(["inspect", "--format", `{{(index .NetworkSettings.Networks "${NET}").IPAddress}}`, n]);
    const gw = await ok(["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"]);
    const port = (u: string) => new URL(u).port;
    // Sanity: the check itself works (the agent's own service answers on loopback).
    expect(await reaches("http://127.0.0.1:7000/")).toBe(true);
    for (const url of ["https://api.anthropic.com/", "http://1.1.1.1/", `http://${await ipOf(LITELLM)}:4000/`, `http://${await ipOf(STUB)}:8000/v1/models`,
      `http://${gw}:${port(bridgeUrl)}/`, `http://${gw}:${port(stubUrl)}/`, "http://host.docker.internal:" + port(bridgeUrl) + "/"]) {
      expect(await reaches(url), `the agent reached ${url}`).toBe(false);
    }
    const env = await ok(["inspect", "--format", "{{json .Config.Env}}", agentName]);
    expect(env).not.toContain(BRIDGE_KEY); expect(env).not.toContain(UPSTREAM_KEY);
  }, 180_000);

  it("a turn on the Local model answers after a real tool round trip, through the tunnel only", async () => {
    const before = (await stubLog()).length;
    const events = await drain(provider.runTurn({ agentId: AGENT, sessionRef: undefined, prompt: `Run the shell command \`echo ${MARK}\` and tell me what it printed.`, model: "qwen" }));
    const said = events.flatMap((e) => ((e as { type?: string }).type === "text" ? [(e as { text: string }).text] : [])).join("");
    // The mark appears only in the stub's second answer, which repeats the tool result: so Bash really ran in the container.
    expect(said, JSON.stringify(events).slice(0, 2000)).toContain(`The command printed: ${MARK}`);
    expect(events.some((e) => (e as { type?: string }).type === "tool")).toBe(true);
    const seen = (await stubLog()).slice(before);
    // LiteLLM called only chat completions, with its own upstream key; the tool result came back to the model.
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) { expect(s.path).toBe("/v1/chat/completions"); expect(s.auth).toBe(`Bearer ${UPSTREAM_KEY}`); }
    expect(seen.some((s) => s.tools.includes("Bash") && !s.tool)).toBe(true);
    expect(seen.some((s) => s.tool)).toBe(true);
    // Nothing of either key reached the agent's disk or the stream.
    expect(JSON.stringify(events)).not.toMatch(new RegExp(`${BRIDGE_KEY}|${UPSTREAM_KEY}`));
    const grep = await exec(["exec", agentName, "sh", "-c", `grep -rlsF -e ${BRIDGE_KEY} -e ${UPSTREAM_KEY} /data /tmp /app 2>/dev/null | head -1`]);
    expect(grep.stdout.trim()).toBe("");
  }, 300_000);

  it("with LiteLLM stopped, the turn fails as local_unreachable and nothing else is tried", async () => {
    await ok(["stop", LITELLM]);
    const before = (await stubLog()).length;
    const e = await drain(provider.runTurn({ agentId: AGENT, sessionRef: undefined, prompt: "hi", model: "qwen" })).then(() => undefined, (x: unknown) => x) as { code?: string } | undefined;
    expect(e?.code).toBe("local_unreachable");
    expect((await stubLog()).length).toBe(before);
  }, 300_000);
});
