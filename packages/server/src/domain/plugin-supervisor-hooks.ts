// #1440 slice 6 [automapal-orcie-be-2]: the routes' PluginHooks (slice 5) backed by the supervisor (slice 2), so install, enable,
// disable, update and remove start and stop the plugin's container (docs/design/plugin-host.md §7).
import type { PluginHost, PluginStatus } from "./plugin-host.js";
import type { PluginHooks, PluginRunStatus } from "./plugins.js";

export interface SupervisorHooksDeps {
  readonly host: PluginHost;
  /** The approved version's package unpacked; returns its folder (PluginStore.unpack). */
  readonly unpack: (id: string, version: string, digest: string) => string;
}

/** The supervisor's state for a plugin the record says is on. Not added, or stopped by the host, means it isn't running. */
export function runStatus(s: PluginStatus | undefined): PluginRunStatus {
  switch (s) {
    case "starting": return { state: "starting" };
    case "running": return { state: "running" };
    case "stopped": return { state: "restarting" }; // crashed, waiting for its restart timer
    default: return { state: "failing" };
  }
}

export function supervisorHooks(d: SupervisorHooksDeps): PluginHooks {
  const { host } = d;
  return {
    async start(p) {
      const packageDir = d.unpack(p.id, p.version, p.digest);
      // #1795 [automapal-orcie-be-4]: the slots go along, so fetch and hook.verify know an install key slot (§14.1) and refuse it.
      host.set({ pluginId: p.id, packageDir, entry: p.manifest.entry, grants: p.grants, name: p.manifest.name, tools: p.manifest.tools,
        ...(p.secretSlots.length ? { secretSlots: p.secretSlots } : {}) });
      host.start(p.id);
      // A start that fails leaves the plugin off: the routes answer 502 and keep the record off, so the supervisor mustn't restart it.
      try { await host.ready(p.id); } catch (e) { host.disable(p.id); throw e; }
    },
    stop(id) { if (host.status(id) !== undefined) host.disable(id); },
    remove({ id }) { if (host.status(id) !== undefined) host.remove(id); },
    status: (id) => runStatus(host.status(id)),
  };
}
