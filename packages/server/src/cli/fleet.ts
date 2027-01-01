// Fleet commands from the old Orcie (docs/GAPS.md, Setup rows): `logs`, `restart` that waits for working agents, and `doctor`.
// Like ops.ts, every side effect goes through `Deps`, so the flows are tested with fakes.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkPrerequisites, down, DRAIN_TIMEOUT_MS, drainServer, endDrain, engineIo, imageBuild, imagesFor, logFile, readSettings, status, up, type Deps } from "./ops.js";
import { currentVm, GATEWAY_COMMENT, readConsent, readVmHardening } from "./vm-harden.js";
import { COLIMA_PROFILE } from "./engine.js";
import { isDockerDesktop, sidecarStatusOk } from "../adapters/docker-runtime.js";
import { runProbe } from "../adapters/docker-probe.js";

/** D121 head 4: what doctor and Settings say about the browser's isolation on Windows. */
export const DOCKER_DESKTOP_ISOLATION_NOTE = "With Docker Desktop the agent's browser runs in its own locked-down container. Orcie's own VM (Colima) adds one more system security layer (AppArmor) that Docker Desktop doesn't have.";
export const WINDOWS_ISOLATION_NOTE = "On Windows the agent's browser runs in its own locked-down container. macOS and Linux add one more system security layer (AppArmor) that Windows doesn't have.";
import { memberReach, memberReachLine } from "./member-reach.js";

const url = (port: number) => `http://127.0.0.1:${port}`;
const serviceToken = (d: Deps): string => { try { return readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { return ""; } };

/** Agent statuses that mean a turn is running or about to: a restart waits for these to end. */
export const BUSY_STATUSES: readonly string[] = ["working", "browsing", "queued"];

/** `orcie logs [-n N] [-f]`: the server log's last lines, or follows it. */
export async function logs(d: Deps, o: { lines?: number; follow?: boolean } = {}): Promise<number> {
  const f = logFile(d);
  if (!existsSync(f)) { d.log(`No server log yet in ${d.dataDir}. Start Orcie with \`orcie up\`.`); return 1; }
  const n = String(Math.max(1, Math.min(10_000, Math.floor(o.lines ?? 100))));
  const r = await d.run("tail", [...(o.follow ? ["-F"] : []), "-n", n, f], { inherit: true });
  return r.code === 0 ? 0 : 1;
}

/** Each agent's live status, from the running server; undefined when it can't be asked. */
export async function fleet(d: Deps, port: number): Promise<Array<{ id: string; name: string; status: string; hostBlock?: string }> | undefined> {
  return (await fleetOf(d, port))?.agents;
}
/** D121 head 4: the same answer with the server's own word on whether its host block is on (false from an older server). */
/** #193: `vm` asks for the server's Docker VM row too (it runs `colima`, so only `orcie doctor` asks, never the restart poll). */
export async function fleetOf(d: Deps, port: number, o: { vm?: boolean; reach?: boolean } = {}): Promise<{ hostBlock: boolean; agents: Array<{ id: string; name: string; status: string; hostBlock?: string }>; lanHttps?: DoctorCheck; vm?: DoctorCheck; reach?: DoctorCheck[] } | undefined> {
  const token = serviceToken(d);
  if (!token) return undefined;
  const r = await d.get(`${url(port)}/api/fleet${[o.vm ? "vm=1" : "", o.reach ? "reach=1" : ""].filter(Boolean).map((q, i) => (i ? "&" : "?") + q).join("")}`, { authorization: `Bearer ${token}` });
  if (r?.status !== 200) return undefined;
  const b = r.body as { agents?: unknown; hostBlock?: unknown; lanHttps?: unknown; vm?: unknown; reach?: unknown };
  const lanHttps = serverRow(b.lanHttps), vm = serverRow(b.vm);
  const reach = Array.isArray(b.reach) ? b.reach.map(serverRow).filter((r): r is DoctorCheck => !!r) : [];
  return Array.isArray(b.agents) ? { hostBlock: b.hostBlock === true, agents: b.agents as Array<{ id: string; name: string; status: string; hostBlock?: string }>, ...(lanHttps ? { lanHttps } : {}), ...(vm ? { vm } : {}), ...(reach.length ? { reach } : {}) } : undefined;
}

/** #181, #193: a row the server words as GET /api/doctor does (home-network HTTPS, Docker VM), or undefined when it's missing or not that shape. */
function serverRow(v: unknown): DoctorCheck | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  if (typeof c["name"] !== "string" || typeof c["detail"] !== "string" || !["ok", "warn", "fail"].includes(c["level"] as string)) return undefined;
  return { name: c["name"], level: c["level"] as DoctorCheck["level"], detail: c["detail"], ...(typeof c["fix"] === "string" ? { fix: c["fix"] } : {}) };
}

/**
 * `orcie restart [--now] [--wait=SECONDS]`: drains (no new turn starts), waits until the running turns finish (default up to 10
 * minutes), then `down` and `up`. If turns are still running when the wait ends, it says who and restarts anyway: each cut turn is
 * retried once after the restart (#453). --now stops the turns without waiting.
 */
export async function restart(d: Deps, o: { now?: boolean; waitMs?: number; pollMs?: number } = {}): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const st = await status(d);
  if (st.running && !o.now) {
    const waitMs = o.waitMs ?? DRAIN_TIMEOUT_MS, pollMs = o.pollMs ?? 2_000;
    // #453 Q118 [automapal-orcie-fe-3]: drain first, as `orcie up` does (what `orcie update` runs on npm): no new turn starts while it
    // waits, the owner sees the wait and can skip it, and it is audited. At the cap it restarts anyway; recover() retries the cut turn.
    const took: { drained?: boolean } = {};
    await drainServer(d, waitMs, took);
    // A server too old for the drain route: wait on the fleet instead, and at the cap restart anyway too.
    let waited = 0, said = -1;
    while (!took.drained) {
      const agents = await fleet(d, s.port);
      if (!agents) { d.log("Couldn't ask the server which agents are working; restarting anyway."); break; }
      const busy = agents.filter((a) => BUSY_STATUSES.includes(a.status));
      if (busy.length === 0) break;
      const names = busy.map((a) => a.name).join(", ");
      if (waited >= waitMs) { d.log(`Still working after ${Math.round(waitMs / 1000)} s: ${names}. Restarting anyway; each cut turn is retried once after the restart.`); break; }
      if (said < 0 || waited - said >= 15_000) { d.log(`Waiting for ${names} to finish (up to ${Math.round((waitMs - waited) / 1000)} s more)...`); said = waited; }
      await d.sleep(pollMs); waited += pollMs;
    }
    const r = await down(d, undefined, { restart: true }).catch(async (e) => { await endDrain(d); throw e; });
    if (r !== 0) { await endDrain(d); return r; }
    return up(d);
  }
  if (st.running) { const r = await down(d, undefined, { restart: true }); if (r !== 0) return r; }
  return up(d);
}

/**
 * `orcie recreate <agent> | --all [--now]`: a new container on the same storage (memory, files and sessions stay), as after a
 * provider sign-in, an image or a resource change. Refuses while a target is working, unless --now (its turn is stopped).
 */
export async function recreate(d: Deps, o: { agent?: string; all?: boolean; now?: boolean }): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  if ((o.agent === undefined) === (o.all !== true)) { d.log("Name one agent, or give --all."); return 1; }
  if (!(await status(d)).running) { d.log(`Orcie is not running on port ${s.port}. Run \`orcie up\` first.`); return 1; }
  const token = serviceToken(d);
  if (!o.now) {
    const agents = await fleet(d, s.port);
    if (!agents) { d.log("Couldn't ask the server which agents are working."); return 1; }
    const want = o.agent?.trim().toLowerCase();
    const busy = agents.filter((a) => (want === undefined || a.name.toLowerCase() === want) && BUSY_STATUSES.includes(a.status));
    if (busy.length) { d.log(`${busy.map((a) => a.name).join(", ")} ${busy.length === 1 ? "is" : "are"} working. Try again when idle, or add --now to stop the turn.`); return 1; }
  }
  const r = await d.post(`${url(s.port)}/api/fleet/recreate`, { authorization: `Bearer ${token}` }, { json: o.all ? { all: true } : { agent: o.agent }, timeoutMs: 600_000 });
  if (!r) { d.log("The server did not answer."); return 1; }
  if (r.status === 404) { d.log(`No agent named "${o.agent}" has a container.`); return 1; }
  const b = r.body as { recreated?: string[]; failed?: string[] } | undefined;
  if (r.status !== 200 && r.status !== 503) { d.log(`The server refused (${r.status}).`); return 1; }
  if (b?.recreated?.length) d.log(`Recreated on the same storage: ${b.recreated.join(", ")}.`);
  else if (!b?.failed?.length) d.log("No agent has a container to recreate.");
  if (b?.failed?.length) { d.log(`Could not recreate: ${b.failed.join(", ")}. See \`orcie logs\`.`); return 1; }
  return 0;
}

/**
 * `orcie disconnect`: Disconnect (C1) from the terminal, as Settings does: outside access ends now, and the cloud is told (retried
 * in the background when it can't be reached). The way back from a link to the wrong account (owner, 2026-12-18).
 */
export async function disconnect(d: Deps): Promise<number> {
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Nothing to disconnect."); return 1; }
  if (!(await status(d)).running) { d.log(`Orcie is not running on port ${s.port}. Run \`orcie up\` first.`); return 1; }
  const token = serviceToken(d);
  const r = token ? await d.post(`${url(s.port)}/api/cloud/device/disconnect`, { authorization: `Bearer ${token}` }) : undefined;
  if (!r) { d.log("The server did not answer."); return 1; }
  const b = (r.body ?? {}) as { code?: unknown; cloud?: unknown };
  if (r.status === 409 && b.code === "not_registered") { d.log("This Orcie isn't linked to an Automapal account. Nothing changed."); return 0; }
  if (r.status === 409 && b.code === "public_fixed") { d.log("This Orcie has a fixed public address, set where it was installed, so it can't be disconnected here."); return 1; }
  if (r.status !== 200) { d.log(`The server refused (${r.status}).`); return 1; }
  d.log(b.cloud === "pending"
    ? "Disconnected: the cloud address and its sign-ins stopped working now. Orcie keeps telling the cloud in the background. Run `sudo orcie connect` to link the right account."
    : "Disconnected: the cloud address and its sign-ins stopped working, and the cloud released the name. Run `sudo orcie connect` to link the right account.");
  return 0;
}

export interface DoctorCheck { readonly name: string; readonly level: "ok" | "warn" | "fail"; readonly detail: string; readonly fix?: string }

/** `orcie doctor`: checks the install and the running stack, and says how to fix each problem. Exit 1 when anything failed. */
export async function doctor(d: Deps): Promise<number> {
  const out: DoctorCheck[] = [];
  const add = (c: DoctorCheck) => out.push(c);
  const s = readSettings(d);
  // D121 head 4: Docker Desktop (always on Windows; on a Mac when the engine says so) has no AppArmor and gets the host block.
  // Asked once, and only in docker mode, the same way main.ts asks it.
  const os = d.os ?? process.platform;
  let serverBlock = false; // the running server's own word that its host block is on (GET /api/fleet)
  const desktop = s?.mode === "docker" && isDockerDesktop(os, os === "darwin"
    ? (await d.run("docker", ["info", "--format", "{{.OperatingSystem}}"]).catch(() => ({ code: 1, stdout: "", stderr: "" }))).stdout : undefined);
  if (!s) {
    add({ name: "Set up", level: "fail", detail: `no settings in ${d.dataDir}`, fix: "Run `orcie setup`." });
  } else {
    add({ name: "Set up", level: "ok", detail: `${s.mode === "fake" ? "fake provider" : "real agents in containers"}, port ${s.port}` });
    for (const c of await checkPrerequisites(d, s.mode)) {
      add({ name: c.name, level: c.ok ? "ok" : c.required ? "fail" : "warn", detail: c.detail, ...(c.ok ? {} : { fix: c.fix }) });
    }
    if (d.prebuilt && os === "linux" && d.npmBin) {
      const npm = await d.run(d.npmBin, ["--version"]).catch(() => ({ code: 127, stdout: "", stderr: "" }));
      add(npm.code === 0
        ? { name: "Bundled npm", level: "ok", detail: `version ${npm.stdout.trim().split("\n")[0] || "unknown"}` }
        : { name: "Bundled npm", level: "warn", detail: "Orcie's bundled npm is missing or does not run", fix: "Reinstall Orcie with its installer to restore its bundled Node.js and npm. Server setup and Claude sign-in do not need a system npm or Claude CLI." });
    }
    const st = await status(d);
    if (!st.running) add({ name: "Server", level: "fail", detail: `not running on port ${s.port}`, fix: "Run `orcie up`." });
    else {
      add({ name: "Server", level: "ok", detail: `running at ${url(s.port)}${st.pid ? ` (pid ${st.pid})` : ""}` });
      if (d.buildId && st.build !== d.buildId) {
        add({ name: "Server build", level: "fail", detail: `running ${st.build ?? "an unknown build"}, installed ${d.buildId}`, fix: "Run `orcie up` (it restarts on the new build)." });
      }
      const f = await fleetOf(d, s.port, { vm: true, reach: true });
      const agents = f?.agents;
      serverBlock = f?.hostBlock === true;
      if (f?.lanHttps) add(f.lanHttps);
      if (f?.vm) add(f.vm);
      for (const r of f?.reach ?? []) add(r);
      if (agents) {
        const bad = agents.filter((a) => a.status === "unhealthy" || a.status === "provider_signed_out");
        add(bad.length
          ? { name: "Agents", level: "warn", detail: bad.map((a) => `${a.name}: ${a.status === "unhealthy" ? "not starting" : "its AI provider is not signed in"}`).join("; "), fix: "See `orcie logs` for why an agent doesn't start; sign in under Settings → AI providers." }
          : { name: "Agents", level: "ok", detail: `${agents.length} agent${agents.length === 1 ? "" : "s"}, none stuck` });
        // D121 head 4: on Docker Desktop every agent is blocked from this computer before it starts. QA on e4ed0592: the row
        // goes by the server's own word that its block is on, never by what Docker says to doctor now.
        if (!serverBlock && desktop) {
          add({ name: "Agents and localhost", level: "fail", detail: "Docker Desktop is running, but the running Orcie isn't blocking agents from this computer (it started before Docker answered, or it's an older build), so agents can reach this computer's localhost",
            fix: "Restart Orcie (`orcie restart`) so every agent is blocked from this computer again." });
        } else if (serverBlock) {
          const of = (k: string) => agents.filter((a) => a.hostBlock === k).map((a) => a.name);
          const [waiting, failed, reachable] = [of("waiting"), of("failed"), of("reachable")];
          const parts = [...(reachable.length ? [`could still reach this computer after the host block, so not started: ${reachable.join(", ")}`] : []),
            ...(failed.length ? [`the host block couldn't be set, so not started: ${failed.join(", ")}`] : []),
            ...(waiting.length ? [`waiting for host block: ${waiting.join(", ")}`] : [])];
          add(parts.length === 0
            ? { name: "Agents and localhost", level: "ok", detail: "every agent is blocked from this computer before it starts" }
            : { name: "Agents and localhost", level: reachable.length || failed.length ? "fail" : "warn", detail: parts.join("; "),
                fix: reachable.length || failed.length ? "Update Docker Desktop, then `orcie recreate <agent>`. If it still doesn't start, see `orcie logs`." : "This takes a few seconds per agent; run `orcie doctor` again." });
        }
      }
    }
    const reach = memberReach(d.dataDir, d.workspaceId);
    if (reach) add(memberReachLine(reach));
    if (s.mode === "docker") {
      const providers = d.credentials.list("provider");
      add(providers.length
        ? { name: "AI providers", level: "ok", detail: providers.join(", ") }
        : { name: "AI providers", level: "fail", detail: "none signed in, so no agent can answer", fix: "Sign in on the page under Settings → AI providers, or run `orcie provider signin <name>`." }); // #1001: names no provider
      if (d.buildId) {
        const img = imagesFor(d.buildId);
        let browserBuilt = false;
        for (const [name, image, required] of [["Agent image", img.agent, true], ["Browser image", img.browser, false], ...(s.geminiImage ? [["Gemini image", img.gemini, false] as const] : []), ...(s.codexImage ? [["Codex (OpenAI) image", img.codex, false] as const] : [])] as const) {
          const b = await imageBuild(d, image);
          if (image === img.browser) browserBuilt = b !== undefined;
          if (b === d.buildId) add({ name, level: "ok", detail: image });
          else add({ name, level: required ? "fail" : "warn", detail: b ? `${image} is from ${b}` : `${image} is missing`, fix: "Run `orcie up` or `orcie setup`; both rebuild images from another build." });
        }
        // D58: the browser runs only under the orcie-browser AppArmor profile; elsewhere agents answer without it. The probe
        // needs the browser image: without it there is nothing to say about the profile (the image row already warns).
        if (browserBuilt && desktop) {
          // D121 head 4: Docker Desktop's WSL 2 engine has no AppArmor, so the sidecar is held to the other checks (seccomp 2,
          // NoNewPrivs 1, CapEff 0, read-only root; docker-runtime.ts). Doctor runs the same kind of container and reads what
          // the kernel says about it, so a Docker that ignores those options shows here.
          const probe = await runProbe((argv) => d.run("docker", argv), ["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--network", "none", "--entrypoint", "cat", img.browser, "/proc/self/status"]).catch(() => ({ code: 1, stdout: "", stderr: "" }));
          add(probe.code === 0 && sidecarStatusOk(probe.stdout)
            ? { name: "Browser sandbox", level: "ok", detail: os === "win32" ? WINDOWS_ISOLATION_NOTE : DOCKER_DESKTOP_ISOLATION_NOTE }
            : { name: "Browser sandbox", level: "warn", detail: "Docker didn't confine a test container (seccomp, no-new-privileges, no capabilities), so the agent's browser stays off", fix: os === "win32" ? "Update Docker Desktop and check it uses the WSL 2 engine; then run `orcie doctor` again." : "Update Docker Desktop, then run `orcie doctor` again." });
        } else if (browserBuilt) {
        const probe = await runProbe((argv) => d.run("docker", argv), ["--security-opt", "apparmor=orcie-browser", "--entrypoint", "cat", img.browser, "/proc/self/attr/current"]).catch(() => ({ code: 1, stdout: "", stderr: "" }));
        const attr = probe.stdout.trim();
        add(probe.code === 0 && attr === "orcie-browser (enforce)"
          ? { name: "Browser sandbox", level: "ok", detail: "orcie-browser AppArmor profile in enforce" }
          : { name: "Browser sandbox", level: "warn", detail: probe.code === 0 ? `runs as ${attr || "unknown"}, not orcie-browser (enforce)` : "the orcie-browser AppArmor profile is not loaded on the Docker host", fix: await browserFix(d) });
        }
        // docs/design/vm-hardening.md: checked live, so a VM restarted without `orcie up` shows too.
        const vm = await currentVm(engineIo(d, false));
        if (vm.kind === "own") {
          const colima = vm.colima;
          const r = await d.run(colima, ["ssh", "-p", COLIMA_PROFILE, "--", "sudo", "iptables", "-S", "DOCKER-USER"], { timeoutMs: 30_000 }).catch(() => ({ code: 1, stdout: "", stderr: "" }));
          const n = r.stdout.split("\n").filter((l) => l.includes(`--comment ${GATEWAY_COMMENT}`) && l.includes("-j DROP")).length;
          add(r.code === 0 && n === 1
            ? { name: "Agents and localhost", level: "ok", detail: "Orcie's VM blocks agents from this computer's localhost" }
            : { name: "Agents and localhost", level: "warn", detail: "the VM firewall rule isn't set, so agents can reach this computer's localhost", fix: "Run `orcie up` to set it again. Orcie's own pages still need your sign-in." });
        } else {
          if (vm.kind === "shared") {
            const c = readConsent(d.dataDir)[vm.profile];
            add(c === true
              ? { name: "Browser profile consent", level: "ok", detail: `allowed for your Colima VM "${vm.profile}" (withdraw with \`orcie browser-profile off\`)` }
              : { name: "Browser profile consent", level: "warn", detail: `${c === false ? "not allowed" : "not asked yet"} for your Colima VM "${vm.profile}", so agents' browsers are off`, fix: "Run `orcie browser-profile on` to allow it." });
          }
          // The host block's own row (above) says it, from the server; and a Docker Desktop the server isn't blocking already failed.
          if (!serverBlock && !desktop && readVmHardening(d.dataDir)) add({ name: "Agents and localhost", level: "warn", detail: "Docker here isn't Orcie's own VM, so agents can reach this computer's localhost (their browser can't: its proxy refuses private addresses)", fix: "Orcie's own pages still need your sign-in; keep other local services behind a password." });
        }
      }
    }
    try {
      const df = await d.run("df", ["-Pk", d.dataDir]);
      const free = Number(df.stdout.trim().split("\n").pop()?.split(/\s+/)[3]);
      if (Number.isFinite(free)) {
        const gb = free / 1024 / 1024;
        add({ name: "Disk", level: gb < 2 ? "fail" : gb < 10 ? "warn" : "ok", detail: `${gb.toFixed(1)} GB free for ${d.dataDir}`, ...(gb < 10 ? { fix: "Free some disk space; agents and their browsers write under the data folder." } : {}) });
      }
    } catch { /* df missing: say nothing */ }
    try {
      const size = statSync(logFile(d)).size;
      if (size > 200 * 1024 * 1024) add({ name: "Server log", level: "warn", detail: `${Math.round(size / 1024 / 1024)} MB`, fix: `It is safe to empty ${logFile(d)} while Orcie is stopped.` });
    } catch { /* no log yet */ }
  }
  const mark = { ok: "ok  ", warn: "warn", fail: "FAIL" } as const;
  for (const c of out) {
    d.log(`${mark[c.level]}  ${c.name}: ${c.detail}`);
    if (c.fix) d.log(`      → ${c.fix}`);
  }
  const fails = out.filter((c) => c.level === "fail").length, warns = out.filter((c) => c.level === "warn").length;
  d.log(fails ? `${fails} problem${fails === 1 ? "" : "s"} to fix${warns ? `, ${warns} warning${warns === 1 ? "" : "s"}` : ""}.` : warns ? `No problems; ${warns} warning${warns === 1 ? "" : "s"}.` : "Everything looks fine.");
  return fails ? 1 : 0;
}

/** D58: what to do about the browser's profile, by engine: always a command the owner can run (lead). */
async function browserFix(d: Deps): Promise<string> {
  const vm = await currentVm(engineIo(d, false));
  if (vm.kind === "own") return "Agents still answer, with their browser off. Run `orcie up`: it loads the profile in Orcie's VM.";
  if (vm.kind === "shared") return readConsent(d.dataDir)[vm.profile] === true
    ? "Agents still answer, with their browser off. Run `orcie up`: it loads the profile in your Colima VM."
    : "Agents still answer, with their browser off. Run `orcie browser-profile on` to let Orcie load it into your Colima VM (it asks first).";
  if ((d.os ?? process.platform) === "linux") return "Agents still answer, with their browser off. Load the profile with `sudo apparmor_parser -r /etc/apparmor.d/orcie-browser` (`sudo orcie setup --server` puts the file there; run it again if the file is missing).";
  return "Agents still answer, with their browser off. The browser needs Colima; Docker Desktop and OrbStack can't run it safely.";
}
