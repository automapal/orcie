// D58(d), lead's decision on #96: on wrong_profile or browser_start_failed the agent runs with its browser off; the owner gets one
// notice in the agent's DM (again only after a clean start) and every refusal is audited with fixed words.
import { describe, expect, it } from "vitest";
import { createBrowserOffNotice } from "../../src/domain/browser-off.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import type { AuditEvent, ContainerInfo, ContainerRuntime, ContainerSpec } from "../../src/ports.js";

function world() {
  const posts: Array<{ conversationId: string; text: string }> = []; const audits: AuditEvent[] = [];
  const store = {
    agent: (id: string) => (id === "ada" ? ({ id: "ada", name: "Ada", dmId: "dm-ada" } as never) : undefined),
    append: (m: { conversationId: string; text: string }) => { posts.push({ conversationId: m.conversationId, text: m.text }); return { status: "created" } as never; },
  };
  const audit = { record: (e: AuditEvent) => audits.push(e), recent: () => [] } as never;
  return { posts, audits, notice: createBrowserOffNotice({ store, audit, clock: { now: () => new Date(0) } }) };
}

describe("browser off at start (D58(d))", () => {
  it("tells the owner once per run of refusals, audits every one with fixed words, and tells again after a clean start", () => {
    const w = world();
    w.notice("ada", { code: "wrong_profile", removal: "removed" });
    w.notice("ada", { code: "wrong_profile", removal: "killed" });
    expect(w.posts).toEqual([{ conversationId: "dm-ada", text: expect.stringContaining("Ada is working without its browser") }]);
    expect(w.posts[0]!.text).toContain("wrong_profile");
    expect(w.audits.map((a) => [a.kind, a.agentId, a.detail])).toEqual([["browser.off", "ada", "wrong_profile; sidecar removed"], ["browser.off", "ada", "wrong_profile; sidecar killed"]]);
    w.notice("ada", undefined); // a clean start
    w.notice("ada", { code: "browser_start_failed", removal: "removed" });
    expect(w.posts).toHaveLength(2);
    expect(w.posts[1]!.text).toContain("browser_start_failed");
    w.notice("ghost", { code: "wrong_profile", removal: "removed" });
    expect(w.posts).toHaveLength(2); // no DM to post in
  });
  it("agent containers pass the runtime's browserOff on for an agent with its browser on, and nothing for one without", async () => {
    const seen: Array<[string, unknown]> = [];
    let next: ContainerInfo = { state: "running", browserOff: { code: "wrong_profile", removal: "removed" } };
    const specs: ContainerSpec[] = [];
    const runtime = { ensure: async (s: ContainerSpec) => { specs.push(s); return next; }, inspect: async () => ({ state: "running" }) } as unknown as ContainerRuntime;
    const credentials = { get: (k: string) => (k === "provider" || k === "agent" ? "x" : undefined), put: () => undefined, remove: () => true, list: () => [] } as never;
    const c = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: "/tmp/orcie-browser-off-test", browser: { image: "orcie-browser:1", seccompProfile: "/opt/x/chromium.json" } } as never);
    c.useBrowserOff!((id, off) => seen.push([id, off]));
    let browserOn = true;
    c.useBrowser(() => browserOn);
    c.useProvider(() => "claude");
    const info = await c.ensure("ada");
    expect(info.browserOff).toEqual({ code: "wrong_profile", removal: "removed" }); // the agent still started
    next = { state: "running" };
    await c.ensure("ada");
    browserOn = false;
    await c.ensure("ada");
    // D62: a clean ensure says nothing any more (the sidecar starts per turn and clears its own mark), so a start_failed
    // notice isn't reset by every turn's ensure.
    expect(seen).toEqual([["ada", { code: "wrong_profile", removal: "removed" }]]);
    expect(specs.map((s) => s.browser !== undefined)).toEqual([true, true, false]);
  });
});
