// #1440 [automapal-orcie-be]: the "hello" plugin from docs/guide/first-plugin.md, run as a real Node process against the real
// plugin host, so the guide's code can't drift from the protocol (docs/design/plugin-host.md §4). Docker is swapped for `node`.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost } from "../../src/domain/plugin-host.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const example = fileURLToPath(new URL("../../../../docs/guide/examples/hello-notify/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(example, "orcie-plugin.json"), "utf8")) as { id: string; entry: string; ports: PluginGrants["ports"] };

/** The plugin as a plain child process, standing in for the container. */
function nodeProcess(spec: PluginProcessSpec): PluginProcess {
  const child = spawn(process.execPath, [join(spec.packageDir, spec.entry)], { stdio: ["pipe", "pipe", "pipe"], env: { ORCIE_PLUGIN_ID: spec.pluginId, ORCIE_API: "1" } });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdin.on("error", () => {});
  return {
    write: (line) => { child.stdin.write(line); },
    onStdout: (cb) => { child.stdout.on("data", cb); },
    onStderr: (cb) => { child.stderr.on("data", cb); },
    onExit: (cb) => { child.on("exit", (code) => cb(code)); },
    kill: () => { child.kill("SIGKILL"); },
  };
}

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  if (!ok()) throw new Error(`timed out waiting for ${what}`);
};

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("#1440 the first-plugin guide's hello plugin", () => {
  it("registers its channel, says ready, and logs a notice sent to a member who turned it on", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1440guide-"));
    const prefs = openSqliteNotificationPrefs(dir, "w1");
    const log: AuditEvent[] = [];
    const audit = { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never;
    const notifier = createNotifier({ prefs, audit, now: () => new Date() });
    const host = createPluginHost({
      notifier, prefs, store: openSqlitePlugins(dir, "w1"), audit, now: () => new Date(), serverKey: { load: () => Buffer.alloc(32, 7) },
      processes: nodeProcess,
    });
    try {
      host.add({ pluginId: manifest.id, packageDir: example, entry: manifest.entry, grants: { ports: manifest.ports, net: [], secrets: [], people: [] } });
      await until(() => host.status("hello") === "running", "ready");
      expect(log.map((e) => e.kind)).toContain("plugin.started");
      expect(notifier.list("p1").find((c) => c.id === "hello--notes")).toMatchObject({ label: "Hello notes", on: false });

      expect(notifier.setOn("p1", "hello--notes", true)).toBe(true);
      await notifier.notify(["p1"], { title: "Ana needs your answer", text: "Request #7 is waiting in Needs you.", link: "/needs" });
      await until(() => host.stderrLog("hello").includes("hello: Ana needs your answer"), "the notice in the log");
      const text = host.stderrLog("hello");
      expect(text).toContain("[info] hello is ready");
      expect(text).toContain(`(for ${host.personRef("hello", "p1").slice(0, 8)}`);
      expect(text).not.toContain("p1)");
    } finally {
      host.stopAll();
    }
  });
});
