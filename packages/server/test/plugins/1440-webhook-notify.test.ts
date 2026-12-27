// #1440 [automapal-orcie-be-3]: the official webhook-notify plugin (orcie-plugins main 56d682ba, plugins/webhook-notify, vendored
// verbatim in fixtures/webhook-notify) run as a real Node process through the real plugin host and pluginFetcher, with its
// `url: true` WEBHOOK_URL slot granted for one host (docs/design/plugin-host.md §2, §5, §6). The pinned-request hook is the receiver;
// the URL must never show in what the plugin gets back or in any log.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost } from "../../src/domain/plugin-host.js";
import { pluginFetcher } from "../../src/adapters/plugin-fetch.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, NotificationChannel, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

const pkg = fileURLToPath(new URL("./fixtures/webhook-notify/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(pkg, "orcie-plugin.json"), "utf8")) as {
  id: string; entry: string; ports: PluginGrants["ports"]; secrets: { name: string; url?: boolean }[];
};
const HOST = "hooks.example.com";
const CHANNEL = `${manifest.id}--webhook`;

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

interface Received { ip: string; host: string; url: string; method: string; headers: Record<string, string>; body: string }

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("#1440 the webhook-notify plugin through the plugin host", () => {
  it("POSTs {title,text} JSON to the approved host, maps a 3xx to webhook_redirected, and is refused a URL on another host", async () => {
    expect(manifest.secrets).toEqual([expect.objectContaining({ name: "WEBHOOK_URL", url: true })]);
    dir = mkdtempSync(join(tmpdir(), "orcie-1440whn-"));
    const prefs = openSqliteNotificationPrefs(dir, "w1");
    const log: AuditEvent[] = [];
    const audit = { record: (e: AuditEvent) => { log.push(e); }, recent: () => [] } as never;
    const notifier = createNotifier({ prefs, audit, now: () => new Date() });
    // Keep the channel the host registers, so a send's refusal code can be seen (notifier.notify only audits notify.failed).
    let channel: NotificationChannel | undefined;
    const register = notifier.register.bind(notifier);
    notifier.register = (ch) => { if (ch.id === CHANNEL) channel = ch; register(ch); };

    let webhookUrl = `https://${HOST}/T123/secret-path?k=abc`;
    // The receiver echoes the URL it was sent to, in a header and the body, to check what the plugin gets back is redacted.
    const echo = () => new Response(`posted to ${webhookUrl}`, { status: 200, headers: { "x-echo": webhookUrl } });
    let reply = echo;
    const received: Received[] = [];
    const results: unknown[] = [];
    const inner = pluginFetcher({
      audit, own: new Set(), now: () => Date.now(), resolve: async () => ["93.184.216.34"],
      secretValue: (id, name) => (id === manifest.id && name === "WEBHOOK_URL" ? webhookUrl : undefined),
      request: async (a, u, init) => {
        received.push({ ip: a.ip, host: a.host, url: u.href, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) }, body: String(init.body ?? "") });
        return reply();
      },
    });
    // What the plugin's `fetch` call answers (the result the plugin sees), recorded on its way back.
    const fetcher: typeof inner = (p) => { const f = inner(p); return async (params) => { const res = await f(params); results.push(res); return res; }; };
    const host = createPluginHost({
      notifier, prefs, store: openSqlitePlugins(dir, "w1"), audit, now: () => new Date(), serverKey: { load: () => Buffer.alloc(32, 7) },
      processes: nodeProcess, fetcher,
    });
    try {
      host.add({
        pluginId: manifest.id, packageDir: pkg, entry: manifest.entry,
        grants: { ports: manifest.ports, net: [], secrets: ["WEBHOOK_URL"], people: [] },
        secretSlots: [{ name: "WEBHOOK_URL", hosts: [], urlHost: HOST }],
      });
      await until(() => host.status(manifest.id) === "running", "ready");
      expect(channel?.id).toBe(CHANNEL);
      expect(notifier.setOn("p1", CHANNEL, true)).toBe(true);

      // 1. A notice reaches the approved host as a POST of {title, text} JSON, pinned to the checked address.
      await notifier.notify(["p1"], { title: "Ana needs  your\nanswer", text: "Request #7 is waiting.\nOpen Needs you.", link: "/needs" });
      await until(() => log.some((e) => e.kind === "notify.sent" || e.kind === "notify.failed"), "the notice to be sent");
      expect(log.map((e) => e.kind)).toContain("notify.sent");
      expect(received).toHaveLength(1);
      const r = received[0]!;
      expect(r).toMatchObject({ ip: "93.184.216.34", host: HOST, url: webhookUrl, method: "POST" });
      expect(Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]))["content-type"]).toBe("application/json");
      expect(JSON.parse(r.body)).toEqual({ title: "Ana needs your answer", text: "Request #7 is waiting.\nOpen Needs you." });

      // 2. A 3xx isn't followed: the plugin refuses with webhook_redirected. Its Location (here the secret URL itself) is dropped.
      reply = () => new Response(null, { status: 302, headers: { location: webhookUrl } });
      await expect(channel!.send({ personId: "p1" }, { title: "t", text: "x" })).rejects.toMatchObject({ code: "webhook_redirected" });
      expect(received).toHaveLength(2);

      // 3. The owner's URL on a host other than the approved one is refused before anything is sent.
      reply = echo;
      webhookUrl = "https://other.example.net/x";
      await expect(channel!.send({ personId: "p1" }, { title: "t", text: "x" })).rejects.toMatchObject({ code: "secret_not_allowed" });
      expect(received).toHaveLength(2);
      expect(log.some((e) => e.kind === "plugin.refused" && e.detail === `${manifest.id} secret_not_allowed`)).toBe(true);

      // The URL is the owner's secret: it never shows in the fetch results the plugin got, the audit log or the plugin's log.
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ status: 200 });
      expect(JSON.stringify(results[0])).toContain("[secret]");
      expect(results[1]).toMatchObject({ status: 302 });
      expect(JSON.stringify(results[1]).toLowerCase()).not.toContain("location");
      for (const [what, text] of [["results", JSON.stringify(results)], ["audit", JSON.stringify(log)], ["plugin log", host.stderrLog(manifest.id)]] as const) {
        for (const leak of ["secret-path", "k=abc", "T123", "other.example.net"]) expect(text, `${what} has ${leak}`).not.toContain(leak);
      }
    } finally {
      host.stopAll();
    }
  });
});
