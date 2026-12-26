// #1440 slice 2: the plugin supervisor (docs/design/plugin-host.md §3, §4) [automapal-orcie-be]. One per enabled plugin. It starts
// the container through an injected `spawn` (adapters/plugin-spawn.ts runs Docker with `pluginDockerArgs`; tests run a plugin
// in-process), does the start-up handshake (`initialize`, `register` calls, `ready` within 20 s), adds the plugin's notify channels
// to the notifier while it runs, and restarts it after a crash: 1 s, doubling, capped at 5 min, and "failing" after 5 crashes in
// 10 min. stderr goes to the local log, capped at 64 KB a minute, never to the audit.
import {
  PLUGIN_API_VERSION, PLUGIN_LIMITS, type PluginGrants, type PluginNotice,
} from "@orcie/contract";
import type { AuditLog, NotificationChannel } from "../ports.js";
import type { Notifier } from "./notifications.js";
import { buildPluginChannel } from "./plugin-channel.js";
import { createRpcPeer, RPC, RpcError, type RpcPeer } from "./plugin-rpc.js";

/** A running plugin container as the supervisor sees it: lines in, bytes out, and an exit. */
export interface PluginProcess {
  write(line: string): void;
  /** Stops the container for good (not just the local client). Safe to call twice. */
  kill(): void;
  onStdout(cb: (chunk: Uint8Array | string) => void): void;
  onStderr(cb: (chunk: Uint8Array | string) => void): void;
  onExit(cb: (code: number | null) => void): void;
}
export type PluginSpawn = (spec: PluginRunSpec) => PluginProcess;

export interface PluginRunSpec {
  readonly id: string;
  readonly installId: string;
  /** What the owner approved, which may be less than the manifest asked for. */
  readonly grants: PluginGrants;
  /** The unpacked package on the server's disk, mounted read-only at /plugin. */
  readonly packageDir: string;
  /** The manifest's `entry`, a safe relative path (slice 1's validator). */
  readonly entry: string;
  readonly image: string;
}

export type PluginState = "stopped" | "starting" | "running" | "backoff" | "failing";

export const SUPERVISOR_LIMITS = {
  backoffFirstMs: 1000,
  backoffMaxMs: 5 * 60_000,
  crashWindowMs: 10 * 60_000,
  crashesToFail: 5,
  stderrBytesPerMinute: 64 * 1024,
  logTextChars: 2000,
} as const;

export interface PluginSupervisorDeps {
  readonly spawn: PluginSpawn;
  readonly notifier: Notifier;
  /** personId → this install's personRef (plugin-person-ref.ts). */
  personRef(personId: string): string;
  readonly audit: AuditLog;
  /** The local rolling log (not the audit). */
  log(level: "debug" | "info" | "warn" | "error", text: string): void;
  now(): Date;
  readonly timeoutMs?: number;
  readonly readyTimeoutMs?: number;
}

export interface PluginSupervisor {
  readonly id: string;
  state(): PluginState;
  /** Starts the plugin; from "failing" it clears the crash count (the owner turned it on again). */
  start(): void;
  /** Stops it and takes its channels off the notifier. Members' on/off choices are kept. */
  stop(): void;
  /** Calls the running plugin; rejects with RpcError `closed` when it isn't running. */
  call(method: string, params: unknown): Promise<unknown>;
}

const LOG_LEVELS = new Set(["debug", "info", "warn", "error"]);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createPluginSupervisor(spec: PluginRunSpec, deps: PluginSupervisorDeps): PluginSupervisor {
  const timeoutMs = deps.timeoutMs ?? PLUGIN_LIMITS.callTimeoutMs;
  const readyTimeoutMs = deps.readyTimeoutMs ?? PLUGIN_LIMITS.readyTimeoutMs;
  const granted = new Set((spec.grants.ports.notify ?? []).map((e) => e.id));
  let state: PluginState = "stopped";
  let run: { proc: PluginProcess; peer: RpcPeer; startedAt: number; ready: boolean; channels: NotificationChannel[]; readyTimer?: ReturnType<typeof setTimeout> } | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let crashes: number[] = [];
  let streak = 0;
  let stderr = { minute: 0, bytes: 0, capped: false };

  const audit = (kind: string, detail: string) => deps.audit.record({ kind, detail: `${spec.id} ${detail}`.trimEnd() }, deps.now());

  const send = (portId: string): NotificationChannel["send"] => async (to, n) => {
    if (!run?.ready) throw new Error("not running");
    const notice: PluginNotice = { title: n.title, text: n.text, ...(n.link ? { link: n.link } : {}) };
    const r = await run.peer.call("notify.send", { id: portId, personRef: deps.personRef(to.personId), notice }, timeoutMs);
    if (!isObj(r) || r.ok !== true) throw new Error("notify.send didn't answer ok");
  };

  const register = (r: NonNullable<typeof run>, params: unknown) => {
    if (r.ready) throw new RpcError(RPC.refused, "register is only allowed before ready");
    if (!isObj(params)) throw new RpcError(RPC.invalidParams, "register needs an object");
    if (params.port !== "notify") {
      throw new RpcError(RPC.notAvailable, `port "${String(params.port)}" isn't served by this host yet`);
    }
    if (typeof params.id !== "string" || !granted.has(params.id)) throw new RpcError(RPC.refused, "that notify port wasn't granted");
    let ch: NotificationChannel;
    try { ch = buildPluginChannel(spec.id, params, send(params.id)); } catch (e) { throw new RpcError(RPC.invalidParams, (e as Error).message); }
    if (r.channels.some((c) => c.id === ch.id)) throw new RpcError(RPC.refused, "that port is already registered");
    r.channels.push(ch);
    return { ok: true };
  };

  const ready = (r: NonNullable<typeof run>) => {
    if (r.ready) throw new RpcError(RPC.refused, "ready was already sent");
    clearTimeout(r.readyTimer);
    const added: string[] = [];
    try {
      for (const ch of r.channels) { deps.notifier.register(ch); added.push(ch.id); }
    } catch (e) {
      for (const id of added) deps.notifier.unregister(id);
      deps.log("error", `plugin ${spec.id}: a channel couldn't be added: ${(e as Error).message}`);
      crash(r, "register_failed");
      throw new RpcError(RPC.refused, "a channel couldn't be added");
    }
    r.ready = true;
    state = "running";
    audit("plugin.started", "");
    return { ok: true };
  };

  const handler = (r: NonNullable<typeof run>) => (method: string, params: unknown): unknown => {
    if (run !== r) throw new RpcError(RPC.closed, "this run has ended");
    switch (method) {
      case "register": return register(r, params);
      case "ready": return ready(r);
      case "log": {
        if (!isObj(params) || typeof params.level !== "string" || !LOG_LEVELS.has(params.level) || typeof params.text !== "string") {
          throw new RpcError(RPC.invalidParams, "log needs a level and a text");
        }
        deps.log(params.level as "info", `plugin ${spec.id}: ${params.text.slice(0, SUPERVISOR_LIMITS.logTextChars)}`);
        return { ok: true };
      }
      case "fetch": case "kv.get": case "kv.put": case "kv.delete":
        throw new RpcError(RPC.notAvailable, `${method} isn't served by this host yet`);
      default: throw new RpcError(RPC.methodNotFound, `no method "${method}"`);
    }
  };

  const onStderr = (chunk: Uint8Array | string) => {
    const t = deps.now().getTime();
    const minute = Math.floor(t / 60_000);
    if (minute !== stderr.minute) stderr = { minute, bytes: 0, capped: false };
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    const room = SUPERVISOR_LIMITS.stderrBytesPerMinute - stderr.bytes;
    if (room <= 0) {
      if (!stderr.capped) { stderr.capped = true; deps.log("warn", `plugin ${spec.id}: stderr is over 64 KB this minute; the rest is dropped`); }
      return;
    }
    const kept = Buffer.byteLength(text) > room ? Buffer.from(text).subarray(0, room).toString("utf8") : text;
    stderr.bytes += Buffer.byteLength(kept);
    deps.log("info", `plugin ${spec.id} stderr: ${kept}`);
  };

  const takeDown = (r: NonNullable<typeof run>) => {
    clearTimeout(r.readyTimer);
    r.peer.close("the plugin stopped");
    if (r.ready) for (const ch of r.channels) deps.notifier.unregister(ch.id);
    r.proc.kill();
    if (run === r) run = undefined;
  };

  const scheduleRestart = () => {
    const t = deps.now().getTime();
    crashes = crashes.filter((x) => x > t - SUPERVISOR_LIMITS.crashWindowMs);
    crashes.push(t);
    if (crashes.length >= SUPERVISOR_LIMITS.crashesToFail) {
      state = "failing";
      audit("plugin.failing", `${crashes.length} crashes in 10 min`);
      return;
    }
    streak++;
    const delay = Math.min(SUPERVISOR_LIMITS.backoffFirstMs * 2 ** (streak - 1), SUPERVISOR_LIMITS.backoffMaxMs);
    state = "backoff";
    restartTimer = setTimeout(() => { restartTimer = undefined; if (state === "backoff") launch(); }, delay);
  };

  function crash(r: NonNullable<typeof run>, why: string) {
    if (run !== r) return;
    // A run that stayed up for the whole crash window starts the backoff again from 1 s.
    if (r.ready && deps.now().getTime() - r.startedAt >= SUPERVISOR_LIMITS.crashWindowMs) streak = 0;
    takeDown(r);
    audit("plugin.crashed", why);
    scheduleRestart();
  }

  function launch() {
    state = "starting";
    let proc: PluginProcess;
    try { proc = deps.spawn(spec); } catch (e) {
      deps.log("error", `plugin ${spec.id}: couldn't start: ${(e as Error).message}`);
      audit("plugin.crashed", "spawn_failed");
      scheduleRestart();
      return;
    }
    const r: NonNullable<typeof run> = { proc, peer: undefined as unknown as RpcPeer, startedAt: deps.now().getTime(), ready: false, channels: [] };
    r.peer = createRpcPeer({
      write: (line) => proc.write(line),
      handle: (m, p) => handler(r)(m, p),
      timeoutMs,
      maxBytes: PLUGIN_LIMITS.messageBytes,
      onBroken: (reason) => { deps.log("warn", `plugin ${spec.id}: ${reason}`); crash(r, "protocol"); },
    });
    run = r;
    proc.onStdout((c) => r.peer.feed(c));
    proc.onStderr(onStderr);
    proc.onExit((code) => crash(r, `exit ${code ?? "signal"}`));
    r.readyTimer = setTimeout(() => crash(r, "no_ready"), readyTimeoutMs);
    r.peer.call("initialize", { api: PLUGIN_API_VERSION, pluginId: spec.id, grants: spec.grants }, timeoutMs)
      .catch((e: unknown) => { if (!r.ready) crash(r, e instanceof RpcError && e.code === RPC.timeout ? "initialize_timeout" : "initialize_failed"); });
  }

  return {
    id: spec.id,
    state: () => state,
    start() {
      if (state === "starting" || state === "running") return;
      clearTimeout(restartTimer); restartTimer = undefined;
      if (state === "failing" || state === "stopped") { crashes = []; streak = 0; }
      launch();
    },
    stop() {
      clearTimeout(restartTimer); restartTimer = undefined;
      const r = run;
      state = "stopped";
      if (r) { takeDown(r); audit("plugin.stopped", ""); }
    },
    call(method, params) {
      if (!run?.ready) return Promise.reject(new RpcError(RPC.closed, "the plugin isn't running"));
      return run.peer.call(method, params, timeoutMs);
    },
  };
}

/**
 * §3's container flags. `--network none`: no network at all (outbound HTTP is the host's `fetch`). No capabilities, no new
 * privileges, a read-only root with a small /tmp, a non-root user and resource caps. The package read-only at /plugin; no data
 * volume, no vault, no Docker socket, no host paths, and no environment but the plugin id and the API version.
 */
export function pluginDockerArgs(spec: PluginRunSpec): string[] {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(spec.id)) throw new Error(`bad plugin id "${spec.id}"`);
  if (spec.entry.startsWith("/") || spec.entry.split("/").some((s) => s === ".." || s === "")) throw new Error("bad entry path");
  if (!spec.packageDir.startsWith("/") || spec.packageDir.includes(",") || spec.packageDir.includes(":")) throw new Error("bad package dir");
  return [
    "run", "-i", "--rm", "--name", pluginContainerName(spec.id),
    "--network", "none",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,size=16m",
    "--user", "65534:65534",
    "--pids-limit", "64", "--memory", "256m", "--cpus", "0.5",
    "--mount", `type=bind,source=${spec.packageDir},target=/plugin,readonly`,
    "--workdir", "/plugin",
    "-e", `ORCIE_PLUGIN_ID=${spec.id}`, "-e", `ORCIE_API=${PLUGIN_API_VERSION}`,
    spec.image, "node", `/plugin/${spec.entry}`,
  ];
}
export const pluginContainerName = (id: string): string => `orcie-plugin-${id}`;
