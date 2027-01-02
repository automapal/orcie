// D140d: a doctor row in the person's language. The server sends each row's sentence in English (the CLI prints it) plus a
// stable `code` and its `params` (names as arrays, sizes as numbers; backend-3's slice 2a). In English the page shows the
// server's own words, unchanged; in another language it builds the name, the detail and the fix from the code, the params and
// the level. A code it doesn't know, or params that don't fit, keep the server's English, so nothing is ever blank.
// Author: automapal-frontend-dev.
import type { DoctorCheck } from "./api";
import { getLocale, t, type TKey } from "./i18n";
import { formatDate } from "./i18n/dates";

export interface DoctorWords { readonly name: string; readonly detail: string; readonly fix?: string | undefined }

const NAMES: Readonly<Record<string, TKey>> = {
  providers: "doctor.name.providers", agents: "doctor.name.agents", "agents-localhost": "doctor.name.agentsLocalhost",
  "browser-sandbox": "doctor.name.browserSandbox", disk: "doctor.name.disk", "server-log": "doctor.name.serverLog", "lan-https": "doctor.name.lanHttps",
  vm: "doctor.name.vm", "agent-disks": "doctor.name.agentDisks",
};

/** #193: the Docker VM's warnings in the server's order (low disk first), with their sentence and fix. */
const VM_WARNINGS: Readonly<Record<string, { detail: TKey; fix: TKey }>> = {
  low_disk: { detail: "doctor.detail.vm.lowDisk", fix: "doctor.fix.vm.lowDisk" },
  mem_near_vm: { detail: "doctor.detail.vm.memNearVm", fix: "doctor.fix.vm.memNearVm" },
  overcommit: { detail: "doctor.detail.vm.overcommit", fix: "doctor.fix.vm.overcommit" },
  host_mem_tight: { detail: "doctor.detail.vm.hostMemTight", fix: "doctor.fix.vm.hostMemTight" },
};
/** #641: "other VMs running: colima (32.0 GB, stop with `colima stop`)", "" when there are none, undefined when the params don't fit. */
function vmOthers(p: DoctorCheck["params"]): string | undefined {
  const ns = names(p, "others") ?? [], mems = names(p, "othersMemGiB") ?? [], stops = names(p, "othersStop") ?? [];
  if (!ns.length) return "";
  if (mems.length !== ns.length || stops.length !== ns.length) return undefined;
  return t("doctor.detail.vm.others", { vms: list(ns.map((name, i) => t("doctor.detail.vm.other", { name, mem: mems[i]!, stop: stops[i]! }))) });
}
/** #193: "4 CPUs, 8 GB memory (3.2 GB in use), 60 GB disk (40.0 GB free)", or undefined when a size is missing. */
function vmSize(p: DoctorCheck["params"]): string | undefined {
  const cpus = num(p, "cpus"), mem = num(p, "memGiB"), disk = num(p, "diskGiB"), free = num(p, "diskFreeGiB"), used = num(p, "memUsedGiB");
  if (cpus === undefined || mem === undefined || disk === undefined || free === undefined) return undefined;
  const one = (n: number) => n.toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const v = { cpus, mem, disk, diskFree: one(free) };
  return used === undefined ? t("doctor.detail.vm.sizeNoUse", v) : t("doctor.detail.vm.size", { ...v, memUsed: one(used) });
}

const names = (p: DoctorCheck["params"], k: string): readonly string[] | undefined => {
  const v = p?.[k]; return Array.isArray(v) ? v : undefined;
};
const num = (p: DoctorCheck["params"], k: string): number | undefined => {
  const v = p?.[k]; return typeof v === "number" ? v : undefined;
};
/** Names joined the way the language joins a list ("A、B 和 C"). Plain text. */
function list(xs: readonly string[]): string {
  try { return new Intl.ListFormat(getLocale(), { style: "long", type: "conjunction" }).format(xs); } catch { return xs.join(", "); }
}

/** The sentence parts for a known code, or undefined to keep the server's English. */
function build(c: DoctorCheck): { detail: string; fix?: string } | undefined {
  const p = c.params;
  const failing = c.level !== "ok";
  switch (c.code) {
    case "providers.none_signed_in": return { detail: t("doctor.detail.providers.noneSignedIn"), fix: t("doctor.fix.providers") };
    case "providers.agents_signed_out": {
      const prov = names(p, "providers"), agents = names(p, "agents");
      if (!prov?.length || !agents?.length) return undefined;
      return { detail: t("doctor.detail.providers.agentsSignedOut", { providers: list(prov), agents: list(agents) }), fix: t("doctor.fix.providers") };
    }
    case "providers.ok": { const prov = names(p, "providers"); return prov?.length ? { detail: list(prov) } : undefined; }
    case "agents.start_failed": {
      const agents = names(p, "agents"); if (!agents?.length) return undefined;
      return { detail: t("doctor.detail.agents.startFailed", { agents: list(agents) }), fix: t("doctor.fix.restart") };
    }
    case "agents.ok": { const n = num(p, "count"); return n === undefined ? undefined : { detail: t("doctor.detail.agents.ok", { count: n }) }; }
    case "agents-localhost.ok": return { detail: t("doctor.detail.localhost.ok") };
    case "agents-localhost.problem": {
      const reach = names(p, "reachable") ?? [], failed = names(p, "failed") ?? [], waiting = names(p, "waiting") ?? [];
      const parts = [
        ...(reach.length ? [t("doctor.detail.localhost.reachable", { agents: list(reach) })] : []),
        ...(failed.length ? [t("doctor.detail.localhost.failed", { agents: list(failed) })] : []),
        ...(waiting.length ? [t("doctor.detail.localhost.waiting", { agents: list(waiting) })] : []),
      ];
      if (!parts.length) return undefined;
      return { detail: parts.join(t("doctor.detail.sep")), fix: t(reach.length || failed.length ? "doctor.fix.localhost" : "doctor.fix.localhostWait") };
    }
    case "browser-sandbox.off": {
      const off = names(p, "noBrowser") ?? [], notStarted = names(p, "notStarted") ?? [];
      const parts = [
        ...(off.length ? [t("doctor.detail.browser.noSandbox", { agents: list(off) })] : []),
        ...(notStarted.length ? [t("doctor.detail.browser.notStarted", { agents: list(notStarted) })] : []),
      ];
      return parts.length ? { detail: parts.join(t("doctor.detail.sep")), fix: t("doctor.fix.browser") } : undefined;
    }
    case "disk.free": {
      const gb = num(p, "gb"); if (gb === undefined) return undefined;
      const n = gb.toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      return { detail: t("doctor.detail.disk", { gb: n }), ...(failing ? { fix: t("doctor.fix.disk") } : {}) };
    }
    case "agent-disks.ok": return { detail: t("doctor.detail.agentDisks.ok") };
    case "agent-disks.full": {
      // #1470 [automapal-orcie-be-3]: "Ann (90%) and Bo (87%)".
      const agents = names(p, "agents"), pcts = names(p, "percents");
      if (!agents?.length || pcts?.length !== agents.length) return undefined;
      const each = agents.map((agent, i) => t("doctor.detail.agentDisks.one", { agent, percent: pcts[i]! }));
      return { detail: t("doctor.detail.agentDisks.full", { agents: list(each) }), fix: t("doctor.fix.agentDisks") };
    }
    case "server-log.big": {
      const mb = num(p, "mb"); if (mb === undefined) return undefined;
      return { detail: t("doctor.detail.log", { mb: mb.toLocaleString(getLocale()) }), fix: t("doctor.fix.log") };
    }
    // Q174 (#181) [automapal-orcie-be]: the certificate's end date, a queued order's time (in the reader's zone) and a wait's code.
    case "lan-https.ok": {
      const d = num(p, "days"), u = names(p, "until")?.[0];
      if (d === undefined) return { detail: t("doctor.detail.lan.okNoDays") };
      return { detail: u && !Number.isNaN(Date.parse(u)) ? t("doctor.detail.lan.okUntil", { date: formatDate(u, { dateStyle: "medium", timeZone: "UTC" }), days: d }) : t("doctor.detail.lan.ok", { days: d }) };
    }
    case "lan-https.queued": {
      const r = num(p, "readyBy");
      return { detail: r === undefined ? t("doctor.detail.lan.queued") : t("doctor.detail.lan.queuedUntil", { time: formatDate(r * 1000, { dateStyle: "medium", timeStyle: "short" }) }), fix: t("doctor.fix.lan.queued") };
    }
    case "lan-https.waiting": {
      const s = names(p, "state")?.[0], e = names(p, "error")?.[0];
      const detail = s === "ordering" ? t("doctor.detail.lan.ordering") : s === "renewing" ? t("doctor.detail.lan.renewing") : s === "waiting" && e ? t("doctor.detail.lan.waitingWhy", { error: e }) : t("doctor.detail.lan.waiting");
      return { detail, fix: t("doctor.fix.lan.waiting") };
    }
    case "lan-https.no_lan_interface": return { detail: t("doctor.detail.lan.noLanInterface"), fix: t("doctor.fix.lan.noLanInterface") };
    case "lan-https.not_linked": return { detail: t("doctor.detail.lan.notLinked"), fix: t("doctor.fix.lan.notLinked") };
    case "lan-https.problem": { const e = names(p, "error")?.[0]; return e ? { detail: t("doctor.detail.lan.problem", { error: e }), fix: t("doctor.fix.lan.problem") } : undefined; }
    case "vm.ok": { const size = vmSize(p), others = vmOthers(p); return size && others !== undefined ? { detail: [size, ...(others ? [others] : [])].join(t("doctor.detail.sep")) } : undefined; }
    case "vm.warnings": {
      const size = vmSize(p), others = vmOthers(p), ws = (names(p, "warnings") ?? []).map((w) => VM_WARNINGS[w]);
      if (!size || others === undefined || !ws.length || ws.some((w) => !w)) return undefined;
      const stops = names(p, "othersStop") ?? [];
      // #641: when the Mac is short of memory, the fix names the stop commands of the other VMs.
      const fix = ws[0] === VM_WARNINGS.host_mem_tight && stops.length ? t("doctor.fix.vm.hostMemTightStop", { stops: list(stops.map((s) => `\`${s}\``)) }) : t(ws[0]!.fix);
      return { detail: [size, ...(others ? [others] : []), ...ws.map((w) => t(w!.detail))].join(t("doctor.detail.sep")), fix };
    }
    case "vm.restarting": return { detail: t("doctor.detail.vm.restarting"), fix: t("doctor.fix.vm.restarting") };
    case "vm.resize_failed": { const e = names(p, "error")?.[0]; return e ? { detail: t("doctor.detail.vm.resizeFailed", { error: e }), fix: t("doctor.fix.vm.resizeFailed") } : undefined; }
    case "vm.unreadable": return { detail: t("doctor.detail.vm.unreadable"), fix: t("doctor.fix.vm.unreadable") };
    default: return undefined;
  }
}

export function doctorWords(c: DoctorCheck): DoctorWords {
  const server: DoctorWords = { name: c.name, detail: c.detail, fix: c.fix };
  if (getLocale() === "en" || !c.code) return server;
  const b = build(c);
  if (!b) return server;
  const nameKey = NAMES[c.id];
  return { name: nameKey ? t(nameKey) : c.name, detail: b.detail, fix: b.fix ?? (c.level !== "ok" ? c.fix : undefined) };
}
