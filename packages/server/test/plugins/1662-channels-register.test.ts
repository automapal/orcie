// #1662 slice 1 [automapal-orcie-be-3]: a plugin registers its `ports.channels` entries (docs/design/d1662-chat-channels.md §2):
// an id in the grant is taken, any other is not_granted. A fake process stands in for the container.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNotifier } from "../../src/domain/notifications.js";
import { createPluginHost, type InstalledPlugin } from "../../src/domain/plugin-host.js";
import { openSqlitePlugins } from "../../src/adapters/sqlite-plugins.js";
import { openSqliteNotificationPrefs } from "../../src/adapters/sqlite-notification-prefs.js";
import type { AuditEvent, PluginProcess, PluginProcessSpec } from "../../src/ports.js";

type Msg = Record<string, unknown> & { result?: Record<string, unknown>; error?: { data?: { code?: string } } };

/** A plugin that sends the given registers on initialize, records each answer, then says ready. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  readonly answers: string[] = [];
  constructor(readonly spec: PluginProcessSpec, private readonly registers: Record<string, unknown>[]) {}
  write(line: string) {
    const m = JSON.parse(line) as Msg;
    if (typeof m.method === "string") {
      this.send({ jsonrpc: "2.0", id: m.id, result: {} });
      if (m.method === "initialize") void (async () => {
        for (const r of this.registers) {
          const a = await this.call("register", r);
          this.answers.push(a.error ? `${JSON.stringify(r)} ${a.error.data?.code ?? "?"}` : `${JSON.stringify(r)} ok`);
        }
        await this.call("ready", {});
      })();
    } else this.waiting.get(m.id as number)?.(m);
  }
  private send(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: unknown): Promise<Msg> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() {}
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

let dir = "";
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe("#1662 slice 1: register { port: channels }", () => {
  it("takes a granted channels id and refuses any other with not_granted", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1662reg-"));
    const prefs = openSqliteNotificationPrefs(dir, "w1");
    const audit = { record: (_e: AuditEvent) => {}, recent: () => [] } as never;
    const now = () => new Date("2026-12-29T10:00:00Z");
    const procs: FakePlugin[] = [];
    const registers = [{ port: "channels", id: "groups" }, { port: "channels", id: "other" }, { port: "channels" }, { port: "channels", id: 5 }];
    const host = createPluginHost({
      notifier: createNotifier({ prefs, audit, now }), prefs, store: openSqlitePlugins(dir, "w1"), audit, now, serverKey: { load: () => Buffer.alloc(32, 7) },
      processes: (spec) => { const p = new FakePlugin(spec, registers); procs.push(p); return p; },
    });
    const plugin: InstalledPlugin = {
      pluginId: "acme-chat", packageDir: "/srv/plugins/acme-chat", entry: "index.js", name: "Acme Chat",
      grants: { ports: { hooks: [{ path: "events" }], channels: [{ id: "groups", label: "Chat groups", hook: "events" }] }, net: [], secrets: [], people: [] },
    };
    host.add(plugin);
    await settle();
    expect(procs.at(-1)!.answers).toEqual([
      '{"port":"channels","id":"groups"} ok',
      '{"port":"channels","id":"other"} not_granted',
      '{"port":"channels"} not_granted',
      '{"port":"channels","id":5} not_granted',
    ]);
  });
});
