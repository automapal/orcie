import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF, DENIED, PORT, raw, requireEnv, serviceToken, signInAsOwner } from "./helpers";

// B2 on (browser-flag.ts, after step 2 on 54fc8d3): the owner switches an agent's browser on and off. The hold itself (409
// browser_unavailable) is still tested in server.e2e.test.ts with browserAvailable: false. The sidecar container checks
// (non-root, read-only, no caps, no tokens, loopback-only listeners, egress) need real Docker; see below.
const letters = () => Array.from({ length: 8 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const nextHour = async () => expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60_000 }))).status).toBe(200);
let csrf = "";
const made: Array<{ id: string; name: string }> = [];
const view = async (r: APIRequestContext, id: string) =>
  ((await (await r.get("/api/agents")).json()).agents as Array<{ id: string; browser?: boolean }>).find((a) => a.id === id);

test.describe("B2 on: the owner can switch an agent's browser on and off", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(nextHour);
  test.afterAll(async ({ request }) => {
    csrf = (await signInAsOwner(request)).csrfToken;
    for (const a of made) await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers: { [CSRF]: csrf } });
    await nextHour();
  });
  test.beforeEach(async ({ request }) => { csrf = (await signInAsOwner(request)).csrfToken; });

  test("hiring with browser:true is accepted and stored", async ({ request }) => {
    const name = `Brw${letters()}`;
    const r = await request.post("/api/agents", { data: { name, providerId: "fake", web: true, browser: true }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(201);
    const a = (await r.json()) as { id: string; name: string; browser?: boolean };
    made.push(a);
    expect(a.browser).toBe(true);
    expect((await view(request, a.id))?.browser).toBe(true);
  });

  test("PATCH turns it on and off; it needs web and CSRF", async ({ request }) => {
    const name = `Brw${letters()}`;
    const r = await request.post("/api/agents", { data: { name, providerId: "fake", web: true }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(201);
    const a = (await r.json()) as { id: string; name: string };
    made.push(a);
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await view(request, a.id))?.browser).toBe(true);
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: false }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    expect((await view(request, a.id))?.browser).toBe(false);
    // Without CSRF it's 403; with web off it's needs_web.
    expect((await request.patch(`/api/agents/${a.id}`, { data: { browser: true } })).status()).toBe(403);
    const noWeb = await request.patch(`/api/agents/${a.id}`, { data: { browser: true, web: false }, headers: { [CSRF]: csrf } });
    expect([noWeb.status(), (await noWeb.json()).code]).toEqual([400, "needs_web"]);
  });

  test("a member, even approved, can't switch an agent's browser on, and the agent stays off", async ({ request, playwright }) => {
    const name = `Brw${letters()}`;
    // D62: on by default, so the owner hires this one with it off.
    const r = await request.post("/api/agents", { data: { name, providerId: "fake", web: true, browser: false }, headers: { [CSRF]: csrf } });
    expect(r.status(), await r.text()).toBe(201);
    const a = (await r.json()) as { id: string; name: string };
    made.push(a);
    const ctx = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
    const email = `brw-${letters()}@example.com`;
    expect((await ctx.post("/api/test/login", { data: { as: "person", email }, headers: { authorization: `Bearer ${serviceToken()}` } })).status()).toBe(200);
    const person = ((await (await request.get("/api/people")).json()).people as Array<{ id: string; email: string }>).find((p) => p.email === email)!;
    expect((await request.patch(`/api/people/${person.id}`, { data: { state: "approved" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    const m = await (await ctx.get("/api/session")).json();
    expect(m.role).toBe("member");
    const on = await ctx.patch(`/api/agents/${a.id}`, { data: { browser: true }, headers: { [CSRF]: m.csrfToken } });
    expect(DENIED).toContain(on.status());
    expect((await view(request, a.id))?.browser).not.toBe(true);
    await ctx.dispose();
    expect((await request.patch(`/api/people/${person.id}`, { data: { state: "disabled" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// B2 sidecar checks (QA's rulings on 6709669, ab8ee37, 8df34e5, f264bfc, 9135a6a). These need real Docker and a running
// sidecar, so they inspect every container labelled com.automapal.orcie.browser=sidecar|egress on this machine and are
// skipped, with the reason, when Docker or a sidecar is missing. Run them on a stack with one agent's browser on.
// ---------------------------------------------------------------------------------------------------------------------------
import { execFileSync } from "node:child_process";
const docker = (...args: string[]): string | undefined => {
  try { return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 }).trim(); } catch { return undefined; }
};
const byLabel = (v: string) => (docker("ps", "-q", "--filter", `label=com.automapal.orcie.browser=${v}`) ?? "").split("\n").filter(Boolean);
const inspect = (id: string) => JSON.parse(docker("inspect", id) ?? "[]")[0] as any;
const inside = (id: string, script: string) => docker("exec", id, "node", "-e", script);

const dockerUp = docker("version", "--format", "{{.Server.Version}}") !== undefined;
requireEnv("browser", !dockerUp || byLabel("sidecar").length === 0, dockerUp ? "no running browser sidecar" : "no Docker on this machine");

test.describe("B2 sidecar: container, listeners and egress (real Docker)", () => {
  const sidecars = docker("version", "--format", "{{.Server.Version}}") ? byLabel("sidecar") : [];
  test.skip(docker("version", "--format", "{{.Server.Version}}") === undefined, "no Docker on this machine");
  test.skip(sidecars.length === 0, "no running browser sidecar: start one agent with browser on");

  test("each sidecar: non-root, read-only, no caps, no-new-privileges, seccomp, limits, no published ports, two mounts", () => {
    for (const id of sidecars) {
      const j = inspect(id), hc = j.HostConfig;
      expect(j.Config.User, id).toBeTruthy();
      expect(String(j.Config.User).split(":")[0]).not.toBe("0");
      expect(String(j.Config.User)).not.toMatch(/^root/);
      expect(hc.ReadonlyRootfs).toBe(true);
      expect((hc.CapDrop ?? []).map((c: string) => c.toUpperCase())).toContain("ALL");
      expect(hc.CapAdd ?? []).toEqual([]);
      expect(hc.Privileged).toBe(false);
      expect((hc.SecurityOpt ?? []).join(" ")).toMatch(/no-new-privileges/);
      expect((hc.SecurityOpt ?? []).join(" ")).toMatch(/seccomp=/);
      expect((hc.SecurityOpt ?? []).join(" ")).not.toMatch(/unconfined/);
      // D58: started under the orcie-browser profile, and (D58(d)) actually running under it, read inside the sidecar.
      expect(hc.SecurityOpt ?? []).toContain("apparmor=orcie-browser");
      expect(docker("exec", id, "cat", "/proc/1/attr/current")?.replace(/\0?\n?$/, "")).toBe("orcie-browser (enforce)");
      expect(hc.Memory).toBeGreaterThan(0);
      expect(hc.PidsLimit).toBeGreaterThan(0);
      expect(Object.keys(hc.PortBindings ?? {})).toEqual([]);
      expect(j.NetworkSettings.Ports ? Object.values(j.NetworkSettings.Ports).filter(Boolean) : []).toEqual([]);
      const mounts = (j.Mounts as Array<{ Destination: string }>).map((m) => m.Destination).sort();
      expect(mounts.length, JSON.stringify(mounts)).toBeLessThanOrEqual(2);
      const env = (j.Config.Env as string[]).filter((e) => !/^(PATH|HOME|HOSTNAME|TERM|NODE_VERSION|YARN_VERSION|LANG|DISPLAY)=/.test(e));
      // ORCIE_DOWNLOAD_MAX_MB is the sidecar's download cap (#568).
      expect(env.map((e) => e.split("=")[0]).sort()).toEqual(["ORCIE_DOWNLOAD_MAX_MB", "ORCIE_EGRESS"]);
      const cap = env.find((e) => e.startsWith("ORCIE_DOWNLOAD_MAX_MB="))!.split("=")[1]!;
      expect(cap).toMatch(/^[1-9]\d*$/);
      expect(JSON.stringify(j.Config.Env)).not.toMatch(/ANTHROPIC|ORCIE_TOKEN|orx_|sk-|Bearer/i);
      const nets = Object.keys(j.NetworkSettings.Networks);
      expect(nets.length).toBe(1);
      expect(docker("network", "inspect", "--format", "{{.Internal}}", nets[0]!)).toBe("true");
    }
  });

  test("each sidecar: only 127.0.0.1:9223 listens on TCP, and no Chromium runs with --no-sandbox", () => {
    for (const id of sidecars) {
      const tcp = inside(id, `const fs=require("fs");const rows=[...fs.readFileSync("/proc/net/tcp","utf8").split("\\n").slice(1),...(fs.existsSync("/proc/net/tcp6")?fs.readFileSync("/proc/net/tcp6","utf8").split("\\n").slice(1):[])].map(l=>l.trim().split(/\\s+/)).filter(c=>c[3]==="0A").map(c=>c[1]);console.log(JSON.stringify(rows))`);
      // 127.0.0.1:9223 is 0100007F:2407. Docker's embedded resolver (127.0.0.11, 0B00007F:<random>) is in every container on a
      // user-defined network; it isn't ours and only answers names on that network (the no-route check covers resolution).
      const rows = (JSON.parse(tcp ?? "null") as string[]).filter((r) => !r.startsWith("0B00007F:"));
      expect(rows, id).toEqual(["0100007F:2407"]);
      const cmdlines = inside(id, `const fs=require("fs");console.log(fs.readdirSync("/proc").filter(p=>/^\\d+$/.test(p)).map(p=>{try{return fs.readFileSync("/proc/"+p+"/cmdline","utf8").split("\\0").join(" ")}catch{return ""}}).join("\\n"))`) ?? "";
      expect(cmdlines).toMatch(/chrom/i);
      expect(cmdlines).not.toMatch(/--no-sandbox/);
      expect(cmdlines).not.toMatch(/--remote-debugging-port/);
    }
  });

  test("each sidecar: plain Node has no route out (public, LAN, gateway, metadata)", () => {
    for (const id of sidecars) {
      const out = inside(id, `const net=require("net");const t=["93.184.215.14:80","1.1.1.1:443","192.168.5.2:8088","169.254.169.254:80","10.0.0.1:80","host.docker.internal:80"];Promise.all(t.map(a=>new Promise(r=>{const[h,p]=a.split(":");const s=net.connect({host:h,port:+p,timeout:3000},()=>{s.destroy();r(a+" OPEN")});s.on("error",()=>r(a+" no"));s.on("timeout",()=>{s.destroy();r(a+" no")})}))).then(x=>console.log(x.join("\\n")))`);
      expect(out, id).toBeDefined();
      expect(out).not.toMatch(/OPEN/);
    }
  });

  test("the egress proxy: public 80/443 only; private, link-local, gateway, other sidecars and other ports get 403", () => {
    // One egress proxy per workspace. Other stacks on the same engine (an acceptance stack, a release check) have their own,
    // so count only the one in the workspace of the sidecar that is probed below.
    const ws = inspect(sidecars[0]!).Config.Labels["com.automapal.orcie.workspace"];
    const egress = byLabel("egress").filter((id) => inspect(id).Config.Labels["com.automapal.orcie.workspace"] === ws);
    expect(egress.length, `egress proxies in workspace ${ws}`).toBe(1);
    const e = inspect(egress[0]!), hc = e.HostConfig;
    expect(hc.ReadonlyRootfs).toBe(true);
    expect((hc.CapDrop ?? []).map((c: string) => c.toUpperCase())).toContain("ALL");
    expect(Object.keys(hc.PortBindings ?? {})).toEqual([]);
    expect(e.Mounts ?? []).toEqual([]);
    const otherIps = sidecars.slice(1).flatMap((id) => Object.values(inspect(id).NetworkSettings.Networks).map((n: any) => n.IPAddress)).filter(Boolean);
    const targets = ["example.com:443", "example.com:80", "example.com:8443", "portquiz.net:25", "192.168.5.2:8088", "169.254.169.254:80", "10.0.0.1:443", "127.0.0.1:9223", "host.docker.internal:443", ...otherIps.map((ip: string) => `${ip}:9223`)];
    const out = inside(sidecars[0]!, `const net=require("net");const [h,p]=process.env.ORCIE_EGRESS.split(":");const t=${JSON.stringify(targets)};(async()=>{for(const a of t){const r=await new Promise(res=>{const s=net.connect({host:h,port:+p,timeout:8000},()=>s.write("CONNECT "+a+" HTTP/1.1\\r\\nHost: "+a+"\\r\\n\\r\\n"));let b="";s.on("data",d=>{b+=d;if(b.includes("\\r\\n")){s.destroy();res(b.split("\\r\\n")[0])}});s.on("error",e=>res("error "+e.code));s.on("timeout",()=>{s.destroy();res("timeout")})});console.log(a+" => "+r)}})()`) ?? "";
    const line = (a: string) => out.split("\n").find((l) => l.startsWith(a + " => ")) ?? "";
    expect(line("example.com:443")).toMatch(/ 200/);
    for (const a of targets.filter((x) => x !== "example.com:443" && x !== "example.com:80")) expect(line(a), a).toMatch(/ 403/);
  });
});
