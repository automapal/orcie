import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";

// Agent-browser B2: the sidecar comes and goes with the switch, and stops while the agent (or everything) is paused.
let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("browser sidecar lifecycle", () => {
  it("is passed to the runtime only with the switch on, with its own storage outside the agent's; pause removes it", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-br-"));
    const credentials = openFileCredentials(dir, "default"); credentials.put("provider", "claude", "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz");
    const runtime = new FakeRuntime();
    const stopped: string[] = [];
    (runtime as any).removeBrowser = async (id: string) => { stopped.push(id); }; // D62: removed, never paused
    const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, browser: { image: "orcie-browser:1", seccompProfile: "/opt/x/chromium.json" } });
    const providers = createProviderRegistry();
    providers.register(createClaudeProvider({ runtime, credentials, agentToken: containers.token, fetch: (async () => new Response("")) as unknown as typeof fetch }));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, browserAvailable: true });
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as any).csrfToken;
    const call = (method: string, path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify(body) });
    // D62: on by default; the owner's hire with the browser off gives no sidecar.
    await call("POST", "/api/agents", { name: "Cy", providerId: "claude", model: "sonnet", browser: false });
    await srv.idle();
    expect(runtime.specs.get("cy")!.browser).toBeUndefined();
    await call("PATCH", "/api/agents/cy", { web: true, browser: true });
    await srv.idle();
    const b = runtime.specs.get("cy")!.browser!;
    expect(b).toEqual({ image: "orcie-browser:1", seccompProfile: "/opt/x/chromium.json", storageDir: join(dir, "browser", "cy") });
    expect(b.storageDir.startsWith(runtime.specs.get("cy")!.storageDir)).toBe(false); // never inside the agent's storage
    // The switch itself tells the runtime too (reset() with nothing started: a no-op there, and the server drops its thumbnails).
    expect(stopped).toEqual(["cy"]);
    stopped.length = 0;
    await call("POST", "/api/agents/cy/pause", {});
    await new Promise((res) => setTimeout(res, 50));
    expect(stopped).toEqual(["cy"]);
    await call("POST", "/api/agents/cy/resume", {});
    await call("POST", "/api/pause", {});
    await new Promise((res) => setTimeout(res, 50));
    expect(stopped).toEqual(["cy", "cy"]);
    await call("POST", "/api/resume", {});
    await call("PATCH", "/api/agents/cy", { web: false });
    await srv.idle();
    expect(runtime.specs.get("cy")!.browser).toBeUndefined();
  });
});
