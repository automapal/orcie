// D140d: a doctor row in the person's language. The server sends each row's sentence in English (the CLI prints it) plus a
// stable `code` and its `params` (names as arrays, sizes as numbers; backend-3's slice 2a). In English the page shows the
// server's own words, unchanged; in another language it builds the name, the detail and the fix from the code, the params and
// the level. A code it doesn't know, or params that don't fit, keep the server's English, so nothing is ever blank.
// Author: automapal-frontend-dev.
import type { DoctorCheck } from "./api";
import { getLocale, t, type TKey } from "./i18n";

export interface DoctorWords { readonly name: string; readonly detail: string; readonly fix?: string | undefined }

const NAMES: Readonly<Record<string, TKey>> = {
  providers: "doctor.name.providers", agents: "doctor.name.agents", "agents-localhost": "doctor.name.agentsLocalhost",
  "browser-sandbox": "doctor.name.browserSandbox", disk: "doctor.name.disk", "server-log": "doctor.name.serverLog", "lan-https": "doctor.name.lanHttps",
};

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
    case "server-log.big": {
      const mb = num(p, "mb"); if (mb === undefined) return undefined;
      return { detail: t("doctor.detail.log", { mb: mb.toLocaleString(getLocale()) }), fix: t("doctor.fix.log") };
    }
    case "lan-https.ok": { const d = num(p, "days"); return { detail: d === undefined ? t("doctor.detail.lan.okNoDays") : t("doctor.detail.lan.ok", { days: d }) }; }
    case "lan-https.queued": return { detail: t("doctor.detail.lan.queued"), fix: t("doctor.fix.lan.queued") };
    case "lan-https.waiting": return { detail: t("doctor.detail.lan.waiting"), fix: t("doctor.fix.lan.waiting") };
    case "lan-https.not_linked": return { detail: t("doctor.detail.lan.notLinked"), fix: t("doctor.fix.lan.notLinked") };
    case "lan-https.problem": { const e = names(p, "error")?.[0]; return e ? { detail: t("doctor.detail.lan.problem", { error: e }), fix: t("doctor.fix.lan.problem") } : undefined; }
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
