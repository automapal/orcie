// D131 (owner, 2026-12-16): export and import from Settings. The pure part: the scope the picker builds, the passphrase rule,
// every refusal in words, and what the server sent read defensively. Everything from a bundle (agent names, room titles,
// counts) is untrusted: names are cut and kept as plain text, counts must be whole numbers, and an unknown code reads as
// "something went wrong". Design: docs/design/d131-web.md. Author: automapal-frontend-dev.
import { PASSPHRASE_MAX, PASSPHRASE_MIN, type ExportScope, type ExportView, type ImportFailure, type ImportPreview, type ImportResult } from "./contract";
import { isValidId } from "./contract";
import { getLocale, t } from "./i18n";

export const EXPORT_AGENTS_MAX = 200;
/** As long as the routes allow an agent name (AGENT_NAME_PATTERN) or a room title (ROOM_TITLE_MAX). */
const NAME_MAX = 40, TITLE_MAX = 60;
/** The passphrase is dropped from the page after this long with no typing (design: "after 5 minutes of no input"). */
export const PASSPHRASE_IDLE_MS = 5 * 60_000;
export const EXPORT_POLL_MS = 2_000;

// D140: read in the current language each time (getters); the English is the same as before.
export const EXPORT_TEXT = {
  get needs2fa() { return t("settings.export.needs2fa"); },
  get scopeAgents() { return t("settings.export.scopeAgents"); }, get scopeTeam() { return t("settings.export.scopeTeam"); }, get scopeWorkspace() { return t("settings.export.scopeWorkspace"); },
  get workspaceNote() { return t("settings.export.workspaceNote"); },
  get browser() { return t("settings.export.browser"); },
  get browserWarn() { return t("settings.export.browserWarn"); },
  get vault() { return t("settings.export.vault"); },
  get vaultWarn() { return t("settings.export.vaultWarn"); },
  get vaultWarnAll() { return t("settings.export.vaultWarnAll"); },
  get noRecovery() { return t("settings.export.noRecovery"); },
  get mismatch() { return t("settings.export.mismatch"); },
  failure: {
    get disk_full() { return t("settings.export.failure.diskFull"); },
    get agent_running_export() { return t("settings.export.failure.agentRunning"); },
    get internal() { return t("settings.export.failure.internal"); },
  } as Readonly<Record<NonNullable<ExportView["failure"]>, string>>,
  get expired() { return t("settings.export.expired"); },
  // Backend-dev on c73d7283: what a slice not built yet refuses with (400).
  get includeNotYet() { return t("settings.export.includeNotYet"); },
  get scopeNotYet() { return t("settings.export.scopeNotYet"); },
};

export const IMPORT_TEXT: Readonly<Record<ImportFailure | "rerun_preview" | "too_large_here" | "generic" | "needs_encrypted_connection", string>> = {
  get wrong_passphrase_or_damaged() { return t("settings.export.import.wrongPassphrase"); },
  get too_many_attempts() { return t("settings.export.import.tooManyAttempts"); },
  get not_a_bundle() { return t("settings.export.import.notABundle"); },
  get version_unsupported() { return t("settings.export.import.versionUnsupported"); },
  get kdf_out_of_bounds() { return t("settings.export.import.kdf"); },
  get too_large() { return t("settings.export.import.tooLarge"); },
  get too_large_here() { return t("settings.export.import.tooLargeHere"); },
  get bad_entry() { return t("settings.export.import.badEntry"); },
  get expired() { return t("settings.export.import.expired"); },
  get disk_full() { return t("settings.export.import.diskFull"); },
  get rerun_preview() { return t("settings.export.import.rerunPreview"); },
  get generic() { return t("common.tryAgain"); },
  // D136: refused over a plain-http network address.
  get needs_encrypted_connection() { return t("settings.lan.needsEncrypted"); },
};

export const WARNING_TEXT: Readonly<Record<ImportPreview["warnings"][number], string>> = {
  get browser_signins() { return t("settings.export.warn.browser"); },
  get vault() { return t("settings.export.warn.vault"); },
  get names_changed() { return t("settings.export.warn.names"); },
  get provider_not_signed_in() { return t("settings.export.warn.provider"); },
  get newer_version() { return t("settings.export.warn.newer"); },
};

const IMPORT_FAILURES: readonly string[] = Object.keys(IMPORT_TEXT);
/** The words for a refusal code; an unknown code never shows as itself. */
export const importErrorText = (code: string | undefined): string => (code && IMPORT_FAILURES.includes(code) ? IMPORT_TEXT[code as ImportFailure] : IMPORT_TEXT.generic);
export const exportFailureText = (f: ExportView["failure"]): string => EXPORT_TEXT.failure[f ?? "internal"] ?? EXPORT_TEXT.failure.internal;

/** The passphrase rule, as the server counts it (after NFC). */
export const passLength = (p: string): number => [...p.normalize("NFC")].length;
export const passOk = (p: string): boolean => { const n = passLength(p); return n >= PASSPHRASE_MIN && n <= PASSPHRASE_MAX; };

export type ScopePick = { kind: "agents"; ids: readonly string[] } | { kind: "team"; root: string } | { kind: "workspace" };
/** What the picker sends, or undefined while the pick isn't sendable (no agent, over 200, no team root). */
export function buildScope(p: ScopePick): ExportScope | undefined {
  if (p.kind === "workspace") return { kind: "workspace" };
  if (p.kind === "team") return isValidId(p.root) ? { kind: "team", rootAgentId: p.root } : undefined;
  const ids = [...new Set(p.ids)].filter(isValidId);
  return ids.length >= 1 && ids.length <= EXPORT_AGENTS_MAX ? { kind: "agents", agentIds: ids } : undefined;
}

/** The agent and everyone under it (by `org.manager`), each once, however the managers loop. */
export function teamOf(rootId: string, agents: readonly { id: string; org?: { manager?: unknown } }[]): string[] {
  const out = [rootId]; const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const a of agents) if (a.org?.manager === out[i] && !seen.has(a.id)) { seen.add(a.id); out.push(a.id); }
  }
  return agents.some((a) => a.id === rootId) ? out : [];
}

const count = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const plain = (v: unknown, max: number): string => (typeof v === "string" ? [...v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")].slice(0, max).join("") : "");
const date = (v: unknown): string | undefined => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
const SHA = /^[0-9a-f]{64}$/;

/** GET /api/exports (backend-dev 4a0d357a): the exports kept now, latest first; anything malformed is left out. */
export function normalizeExportList(v: unknown): ExportView[] {
  const list = (v as { exports?: unknown } | null | undefined)?.exports;
  return Array.isArray(list) ? list.slice(0, 50).map(normalizeExportView).filter((x): x is ExportView => x !== undefined) : [];
}
export function normalizeExportView(v: unknown): ExportView | undefined {
  const o = v as Partial<ExportView> | null | undefined;
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !isValidId(o.id)) return undefined;
  const state = o.state === "running" || o.state === "ready" || o.state === "failed" || o.state === "expired" ? o.state : "failed";
  const scope = o.scope === "agents" || o.scope === "team" || o.scope === "workspace" ? o.scope : "agents";
  const p = o.progress as { done?: unknown; total?: unknown } | undefined;
  const progress = p && count(p.total) > 0 ? { done: Math.min(count(p.done), count(p.total)), total: count(p.total) } : undefined;
  const failure = o.failure === "disk_full" || o.failure === "agent_running_export" ? o.failure : state === "failed" ? "internal" as const : undefined;
  return {
    id: o.id, state, scope, agents: count(o.agents), createdAt: date(o.createdAt) ?? "",
    ...(typeof o.bytes === "number" ? { bytes: count(o.bytes) } : {}),
    ...(typeof o.sha256 === "string" && SHA.test(o.sha256) ? { sha256: o.sha256 } : {}),
    ...(date(o.expiresAt) ? { expiresAt: o.expiresAt } : {}),
    ...(failure ? { failure } : {}),
    ...(state === "running" && progress ? { progress } : {}),
  };
}

const RAISED_KEYS = ["sudo", "web", "browser", "autonomy"] as const;
/** What an imported agent turns on above a fresh hire's defaults. The daily limits are token and action counts (agent_budget). */
export type Raised = { sudo?: true; web?: true; browser?: true; diskGb?: number; autonomy?: true; dailyTokens?: number; dailyActions?: number; dailyBudget?: number; vaultGrants?: number };
export type PreviewAgent = Omit<ImportPreview["agents"][number], "raised"> & { raised: Raised };
export type Preview = Omit<ImportPreview, "agents"> & { agents: PreviewAgent[] };
const WARNINGS = Object.keys(WARNING_TEXT) as ImportPreview["warnings"];
export function normalizePreview(v: unknown): Preview | undefined {
  const o = v as Partial<ImportPreview> | null | undefined;
  if (!o || typeof o !== "object" || typeof o.id !== "string" || !isValidId(o.id) || !Array.isArray(o.agents)) return undefined;
  return {
    id: o.id,
    agents: o.agents.slice(0, 1000).map((a) => {
      const r = (a?.raised ?? {}) as Record<string, unknown>;
      const raised: Raised = {};
      for (const k of RAISED_KEYS) if (r[k] === true) (raised as Record<string, unknown>)[k] = true;
      if (count(r.diskGb) > 0) raised.diskGb = count(r.diskGb);
      // Lead on e86fd972: dailyTokens and dailyActions are agent_budget's counts; dailyBudget is money only (dollars).
      if (count(r.dailyTokens) > 0) raised.dailyTokens = count(r.dailyTokens);
      if (count(r.dailyActions) > 0) raised.dailyActions = count(r.dailyActions);
      if (typeof r.dailyBudget === "number" && Number.isFinite(r.dailyBudget) && r.dailyBudget > 0) raised.dailyBudget = Math.round(r.dailyBudget * 100) / 100;
      if (count(r.vaultGrants) > 0) raised.vaultGrants = count(r.vaultGrants);
      const newName = plain(a?.newName, NAME_MAX);
      return { name: plain(a?.name, NAME_MAX) || t("settings.export.noName"), ...(newName ? { newName } : {}), conversations: count(a?.conversations), messages: count(a?.messages),
        notes: count(a?.notes), dataBytes: count(a?.dataBytes), browser: a?.browser === true, raised };
    }),
    rooms: (Array.isArray(o.rooms) ? o.rooms : []).slice(0, 1000).map((r) => ({ title: plain(r?.title, TITLE_MAX) || t("settings.export.noTitle"), agents: count(r?.agents), linked: r?.linked === true })),
    vaultEntries: count(o.vaultEntries), people: count(o.people), schedules: count(o.schedules),
    warnings: (Array.isArray(o.warnings) ? o.warnings : []).filter((w): w is ImportPreview["warnings"][number] => WARNINGS.includes(w)),
  };
}

/** The import result, each agent with its DM when the server sent one (`dmId`, backend-dev 9d01c8ad). */
export type ImportDone = Omit<ImportResult, "agents"> & { agents: Array<{ sourceId: string; id: string; name: string; dmId?: string }> };
export function normalizeResult(v: unknown): ImportDone | undefined {
  const o = v as Partial<ImportResult> | null | undefined;
  if (!o || typeof o !== "object" || !Array.isArray(o.agents)) return undefined;
  return {
    agents: o.agents.filter((a) => a && typeof a.id === "string" && isValidId(a.id)).map((a) => {
      const dmId = (a as { dmId?: unknown }).dmId; // backend-dev 9d01c8ad: the agent's DM here
      return { sourceId: typeof a.sourceId === "string" ? a.sourceId : "", id: a.id, name: plain(a.name, NAME_MAX) || t("settings.export.noName"), ...(typeof dmId === "string" && isValidId(dmId) ? { dmId } : {}) };
    }),
    rooms: count(o.rooms), messages: count(o.messages), vaultEntries: count(o.vaultEntries), schedulesPaused: count(o.schedulesPaused),
  };
}

/** "Turns on: sudo, …": sudo and vault first (they matter most), then the rest; undefined when nothing is raised. */
export function raisedText(r: Raised): { first: string[]; rest: string[] } | undefined {
  const first: string[] = [], rest: string[] = [];
  const nf = getLocale() === "en" ? "en-US" : getLocale();
  if (r.sudo) first.push(t("settings.export.raised.sudo"));
  if (r.vaultGrants) first.push(t("settings.export.raised.vault", { count: r.vaultGrants }));
  if (r.web) rest.push(t("settings.export.raised.web"));
  if (r.browser) rest.push(t("settings.export.raised.browser"));
  if (r.diskGb) rest.push(t("settings.export.raised.disk", { n: r.diskGb }));
  if (r.autonomy) rest.push(t("settings.export.raised.autonomy"));
  // The lead's words: "a 500,000-token daily budget", "a 40 actions-a-day limit"; money as "a $5 daily budget".
  if (r.dailyTokens) rest.push(t("settings.export.raised.tokens", { n: r.dailyTokens.toLocaleString(nf) }));
  if (r.dailyActions) rest.push(t("settings.export.raised.actions", { n: r.dailyActions.toLocaleString(nf) }));
  if (r.dailyBudget) rest.push(t("settings.export.raised.money", { n: r.dailyBudget }));
  return first.length + rest.length ? { first, rest } : undefined;
}

export function bytesText(n: number): string {
  if (n < 1024) return t("settings.export.bytes", { n });
  const units = ["KB", "MB", "GB", "TB"]; let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
