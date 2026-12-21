// The hire wizard (lead, 2026-12-04): a guided form that writes the hire request into HR's DM. It hires nothing itself:
// the owner reads the request in HR's message box and sends it, and HR does the hiring as always (no second way to hire).
// Adapted under D38 from the earlier Orcie "Hire an agent" dialog (name, role, resources, web tools, notes): plain JSX.
import { ModelSelect } from "./ModelSelect";
import { orgOptions } from "./OrgTreeList";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ProviderModels } from "./api";
import type { ProviderAccount } from "./contract";
import { inProviderOrder, signedInFirst } from "./providerOrder";
import { modelLabel } from "./ResourcesDialog";
import { AGENT_NAME_PATTERN, ORG_LIMITS, PROFILE_LIMITS, type HirePlanView } from "./contract";
import { ApiError, SignedOutError } from "./api";
import { t, useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { formatDate } from "./i18n/dates";

/** D114: a hire that runs Claude Code on the owner's Mac. The owner makes it directly (HR's hire tool never makes one). */
export interface HostHire {
  name: string; folder: string; model?: string | undefined; providerAccountId?: string | undefined;
  role: string; skills: string; startingMemory: string;
  /** For the org chart, set right after the hire: team, who it reports to (an agent name, "" for you), what it is for. */
  team: string; managerName: string; purpose: string;
}

/** D114: the plain sentence for a refused host hire. */
export function hostHireErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  const key = `hire.err.${code}` as TKey;
  return t(code !== undefined && HOST_ERRORS.includes(code) ? key : "hire.err.default");
}
const HOST_ERRORS: readonly string[] = ["folder_not_absolute", "folder_missing", "folder_outside_home", "folder_is_home", "folder_in_data", "folder_unsafe",
  "host_agents_unavailable", "host_agents_off", "first_owner_only", "host_claude_only", "host_no_container_options", "name_taken", "provider_not_signed_in", "account_not_for_provider"];
const FOLDER_MAX = 1024;
/** A folder the server may accept: absolute, or ~/ and more. The server does the real checks. */
export const hostFolderOk = (f: string): boolean => { const t = f.trim(); return t.length <= FOLDER_MAX && !/[\0\n\r]/.test(t) && (/^\/./.test(t) || /^~\/./.test(t)); };

export interface HireDraft {
  name: string; role: string; purpose: string; team: string; managerName: string;
  size: "small" | "standard" | "large"; notes: string;
  /** Profile (optional): what it is good at, and background notes it starts with. */
  skills?: string; startingMemory?: string;
  /** P0: the AI provider and one of its models. Left out when the providers couldn't be read; HR then uses its defaults. */
  provider?: { id: string; name: string } | undefined; model?: string | undefined;
  /** #474: the provider account it runs on. Absent: the provider's first signed-in account. [automapal-orcie-fe-4] */
  providerAccount?: { id: string; label: string } | undefined;
}
export const SIZES = { small: "Small · 1 CPU, 2 GB", standard: "Standard · 2 CPUs, 4 GB", large: "Large · 4 CPUs, 8 GB" } as const;
// The contract limits exactly (QA on b10b5cd), so anything HR would refuse is caught here: role as the profile role, team as
// the org team, and what it is for as the org responsibilities.
const LIMITS = { name: 40, role: PROFILE_LIMITS.role, purpose: ORG_LIMITS.responsibilities, team: ORG_LIMITS.team, notes: 1000,
  skills: PROFILE_LIMITS.skills, startingMemory: PROFILE_LIMITS.startingMemory } as const;

/** The request HR reads. One field per line, so HR can map each to the hire it makes. */
export function hirePrompt(d: HireDraft): string {
  const line = (k: string, v: string) => (v.trim() ? `${k}: ${v.trim().replace(/\s+/g, " ")}` : "");
  return [
    `Please hire an agent named ${d.name.trim()}.`,
    line("Role", d.role),
    line("What it is for", d.purpose),
    line("Team", d.team),
    line("Reports to", d.managerName),
    d.provider ? `AI provider: ${d.provider.name} (${d.provider.id})` : "",
    d.provider && d.model ? `Model: ${d.model}` : "",
    `Size: ${SIZES[d.size]}`,
    line("Skills", d.skills ?? ""),
    line("Starting memory", d.startingMemory ?? ""),
    line("Anything else", d.notes),
  ].filter(Boolean).join("\n");
}

/** The providers a hire may use: signed in, with at least one model (P0). */
/** In the contract's order (providerOrder.ts), so the first one is the one HR's server pick would make too. */
export const hireProviders = (all: readonly ProviderModels[]): ProviderModels[] => inProviderOrder(all.filter((p) => p.signedIn && p.models.length > 0));
// Owner: "no need to default to claude". Signed-in providers first, in the contract's order, then the rest; the first signed-in one is preselected.
export { signedInFirst };

/** The time of a plan, for "HR filled this in at 10:42". */
const clock = (at: string) => formatDate(at, { hour: "2-digit", minute: "2-digit" });

export function HireForm({ agents, takenNames, loadProviders, loadAccounts, onOpenSettings, onDone, onSkip, onCancel, side = false, proposal, onHireHost, onSignedOut, focusKey = 0 }: {
  /** D114: set for an owner while host agents are on. Hires straight away; resolves once the agent exists. */
  onHireHost?: ((h: HostHire) => Promise<void>) | undefined;
  onSignedOut?: (() => void) | undefined;
  /** #463: bumped each time the owner opens the form (Hire), which then puts focus in the name field. Left alone when the
   *  form opens by itself for HR's plan, so it never takes focus from someone typing to HR. */
  focusKey?: number;
  /** HR's latest proposed plan (propose_plan). Each new one fills the fields HR gave; the owner can still edit them all. */
  proposal?: HirePlanView | undefined;
  /** The onboarding window (legacy parity): the plan sits beside HR's chat and Send posts it to HR straight away. */
  side?: boolean;
  /** `org` puts "Reports to" in the org chart's order, indented (owner request, 2026-12-16). */
  agents: readonly { id: string; name: string; org?: { manager?: unknown } | undefined }[];
  takenNames: readonly string[];
  /** P0: GET /api/models. The provider step shows only when more than one provider is signed in. */
  loadProviders?: (() => Promise<readonly ProviderModels[]>) | undefined;
  /** #474: GET /api/providers/:id/accounts; absent (or failing) leaves the account unset (the provider's first signed-in account). [automapal-orcie-fe-4] */
  loadAccounts?: ((providerId: string) => Promise<readonly ProviderAccount[]>) | undefined;
  onOpenSettings?: (() => void) | undefined;
  /** Gets the request text; the app opens HR's DM with it in the message box. */
  onDone: (prompt: string) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const tr = useT();
  const [d, setD] = useState<HireDraft>({ name: "", role: "", purpose: "", team: "", managerName: "", size: "standard", notes: "" });
  const set = <K extends keyof HireDraft>(k: K, v: HireDraft[K]) => setD((o) => ({ ...o, [k]: v }));
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focusKey > 0) nameRef.current?.focus(); }, [focusKey]);
  // undefined while loading or when the list couldn't be read (the request then names no provider, as before P0).
  const [providers, setProviders] = useState<ProviderModels[] | undefined>(undefined);
  const [accounts, setAccounts] = useState<readonly ProviderAccount[]>([]);
  const [accountsFor, setAccountsFor] = useState<string | undefined>(undefined);
  const loadAccountsRef = useRef(loadAccounts); loadAccountsRef.current = loadAccounts;
  const onSignedOutRef = useRef(onSignedOut); onSignedOutRef.current = onSignedOut;
  // Every provider this Orcie knows, signed in or not, so the owner sees the choice (and how to unlock one) up front.
  const [known, setKnown] = useState<readonly ProviderModels[]>([]);
  const pick = (p: ProviderModels | undefined) => setD((o) => ({ ...o, provider: p ? { id: p.id, name: p.name } : undefined, model: p?.defaultModel, providerAccount: undefined }));
  useEffect(() => {
    if (!loadProviders) return;
    let live = true;
    loadProviders().then((all) => { if (!live) return; const ok = hireProviders(all); setKnown(signedInFirst(all)); setProviders(ok); pick(ok[0]); }, () => undefined);
    return () => { live = false; };
    // Read once when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // HR's plan: apply each new one (by time) once. Its provider and model wait until the providers are read, and count only
  // if signed in and known; its "reports to" only if it names an agent here.
  const [applied, setApplied] = useState<string | undefined>(undefined);
  const [wantAi, setWantAi] = useState<{ providerId?: string | undefined; model?: string | undefined } | undefined>(undefined);
  useEffect(() => {
    if (!proposal || proposal.at === applied) return;
    setApplied(proposal.at);
    const p = proposal.plan;
    const manager = p.reportsTo === undefined ? undefined : agents.find((a) => a.name.toLowerCase() === p.reportsTo!.trim().toLowerCase())?.name;
    setD((o) => ({
      ...o,
      ...(p.name !== undefined ? { name: p.name } : {}), ...(p.role !== undefined ? { role: p.role } : {}),
      ...(p.purpose !== undefined ? { purpose: p.purpose } : {}), ...(p.team !== undefined ? { team: p.team } : {}),
      ...(manager !== undefined ? { managerName: manager } : {}), ...(p.size !== undefined ? { size: p.size } : {}),
      ...(p.skills !== undefined ? { skills: p.skills } : {}), ...(p.startingMemory !== undefined ? { startingMemory: p.startingMemory } : {}),
    }));
    if (p.providerId !== undefined || p.model !== undefined) setWantAi({ providerId: p.providerId, model: p.model });
  }, [proposal, applied, agents]);
  useEffect(() => {
    if (!wantAi || !providers) return;
    const prov = providers.find((x) => x.id === (wantAi.providerId ?? d.provider?.id));
    if (prov) setD((o) => ({ ...o, provider: { id: prov.id, name: prov.name }, model: wantAi.model !== undefined && prov.models.includes(wantAi.model) ? wantAi.model : prov.defaultModel }));
    setWantAi(undefined);
  }, [wantAi, providers, d.provider?.id]);
  // D114: where it runs. "host" only while onHireHost is given; the folder is sent as typed (the server expands ~/).
  const [where, setWhere] = useState<"container" | "host">("container");
  const host = where === "host" && onHireHost !== undefined;
  // #474: the account picker is only for agents that run on this Mac; an HR hire has no providerAccountId yet. [automapal-orcie-fe-4]
  const accountProvider = host ? "claude" : undefined;
  useEffect(() => {
    setAccounts([]); setAccountsFor(undefined);
    const pid = accountProvider;
    const load = loadAccountsRef.current;
    if (!pid) { setD((o) => o.providerAccount ? { ...o, providerAccount: undefined } : o); return; }
    if (!load) return;
    let live = true;
    load(pid).then((list) => {
      if (!live) return;
      setAccounts(list); setAccountsFor(pid);
      // Same picker as Resources (#474): shown only with 2+ signed-in accounts; the first signed-in one is preselected.
      const signedIn = list.filter((a) => a.signedIn);
      const first = signedIn.length >= 2 ? signedIn[0] : undefined;
      setD((o) => {
        if (!host && o.provider?.id !== pid) return o;
        return { ...o, providerAccount: first ? { id: first.id, label: first.label } : undefined };
      });
    }, (err) => {
      if (!live) return;
      if (err instanceof SignedOutError) onSignedOutRef.current?.();
    });
    return () => { live = false; };
  }, [accountProvider, host]);
  const signedInAccounts = accounts.filter((a) => a.signedIn);
  const showAccount = accountProvider !== undefined && accountsFor === accountProvider && signedInAccounts.length >= 2;
  const accountPicker = showAccount ? (
    <label>{tr("hire.account")}
      <select data-testid="hire-account" value={d.providerAccount?.id ?? signedInAccounts[0]?.id ?? ""}
        onChange={(e) => { const a = signedInAccounts.find((x) => x.id === e.target.value); setD((o) => ({ ...o, providerAccount: a ? { id: a.id, label: a.label } : undefined })); }}>
        {signedInAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
      </select>
    </label>
  ) : null;
  const [folder, setFolder] = useState("");
  const [hostModel, setHostModel] = useState<string | undefined>(undefined);
  const [hiring, setHiring] = useState(false);
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  const claude = known.find((p) => p.id === "claude" && p.models.length > 0);
  const chosen = providers?.find((p) => p.id === d.provider?.id);
  const noProvider = providers !== undefined && providers.length === 0;
  const name = d.name.trim();
  const nameBad = name !== "" && !AGENT_NAME_PATTERN.test(name);
  const taken = name !== "" && takenNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const valid = name !== "" && !nameBad && !taken && d.role.trim() !== "" && d.role.length <= LIMITS.role && d.purpose.length <= LIMITS.purpose
    && d.team.length <= LIMITS.team && d.notes.length <= LIMITS.notes
    && (d.skills ?? "").length <= LIMITS.skills && (d.startingMemory ?? "").length <= LIMITS.startingMemory
    && (!host || hostFolderOk(folder));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || hiring) return;
    if (!host) { onDone(hirePrompt(d)); return; }
    setHiring(true); setHostError(undefined);
    try {
      await onHireHost!({ name, folder: folder.trim(), model: claude ? (hostModel ?? claude.defaultModel) : undefined, ...(d.providerAccount ? { providerAccountId: d.providerAccount.id } : {}), role: d.role.trim(),
        skills: (d.skills ?? "").trim(), startingMemory: (d.startingMemory ?? "").trim(), team: d.team.trim(), managerName: d.managerName, purpose: d.purpose.trim() });
    } catch (err) {
      if (err instanceof SignedOutError) { onSignedOut?.(); return; }
      setHostError(hostHireErrorText(err));
    } finally { setHiring(false); }
  }
  return (
    <form className="create-form hire-form" data-testid="hire-form" onSubmit={submit} aria-label={tr("hire.title")}>
      <h1>{side ? tr("hire.titleSide") : tr("hire.title")}</h1>
      <p className="hint">{side ? tr("hire.hintSide") : tr("hire.hint")}</p>
      {proposal ? <p className="notice" role="status" data-testid="hire-plan-from-hr">{tr("hire.fromHr", { time: clock(proposal.at) })}</p> : null}
      {proposal?.plan.notes ? <div className="hire-plan-note" data-testid="hire-plan-note"><span className="label-text">{tr("hire.hrNote")}</span><p>{proposal.plan.notes}</p></div> : null}
      {proposal?.tainted ? <p className="notice warn" role="status" data-testid="hire-plan-tainted">{tr("hire.tainted")}</p> : null}
      <label><span className="label-text">{tr("hire.name")} <span className="req">{tr("hire.required")}</span></span>
        <input ref={nameRef} data-testid="hire-name" value={d.name} maxLength={LIMITS.name} autoComplete="off" placeholder={tr("hire.namePh")} aria-invalid={nameBad || taken} onChange={(e) => set("name", e.target.value)} />
        {nameBad ? <span className="field-error" data-testid="hire-name-error">{tr("hire.nameBad")}</span> : null}
        {taken ? <span className="field-error" data-testid="hire-name-error">{tr("hire.nameTaken")}</span> : null}
      </label>
      <label><span className="label-text">{tr("hire.role")} <span className="req">{tr("hire.required")}</span></span>
        <input data-testid="hire-role" value={d.role} maxLength={LIMITS.role} placeholder={tr("hire.rolePh")} onChange={(e) => set("role", e.target.value)} />
      </label>
      <label>{tr("hire.purpose")}
        <textarea data-testid="hire-purpose" rows={3} value={d.purpose} maxLength={LIMITS.purpose} placeholder={tr("hire.purposePh")} onChange={(e) => set("purpose", e.target.value)} />
        <span className="counter">{d.purpose.length}/{LIMITS.purpose}</span>
      </label>
      <div className="hire-row">
        <label>{tr("hire.team")} <input data-testid="hire-team" value={d.team} maxLength={LIMITS.team} placeholder={tr("hire.teamPh")} onChange={(e) => set("team", e.target.value)} /></label>
        <label>{tr("hire.reportsTo")}
          <select data-testid="hire-manager" value={d.managerName} onChange={(e) => set("managerName", e.target.value)}>
            <option value="">{tr("hire.you")}</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.name}>{o.label}</option>)}
          </select>
        </label>
      </div>
      {onHireHost ? (
        <fieldset className="ai-pick" data-testid="hire-where">
          <legend>{tr("hire.where")}</legend>
          <div className="ai-cards" role="radiogroup" aria-label={tr("hire.where")}>
            <label className={`ai-card${where === "container" ? " on" : ""}`} data-testid="hire-where-container">
              <input type="radio" name="hire-where" value="container" checked={where === "container"} onChange={() => { setWhere("container"); setHostError(undefined); }} />
              <span className="ai-card-name">{tr("hire.where.container")}</span>
              <span className="ai-card-sub">{tr("hire.where.containerSub")}</span>
            </label>
            <label className={`ai-card${where === "host" ? " on" : ""}`} data-testid="hire-where-host">
              <input type="radio" name="hire-where" value="host" checked={where === "host"} onChange={() => { setWhere("host"); setHostError(undefined); }} />
              <span className="ai-card-name">{tr("hire.where.host")}</span>
              <span className="ai-card-sub">{tr("hire.where.hostSub")}</span>
            </label>
          </div>
          {host ? <>
            <p className="notice warn" role="status" data-testid="hire-host-warn">{tr("hire.hostWarn")}</p>
            <label><span className="label-text">{tr("hire.folder")} <span className="req">{tr("hire.required")}</span></span>
              <input data-testid="hire-host-folder" value={folder} maxLength={FOLDER_MAX} autoComplete="off" spellCheck={false} placeholder={tr("hire.folderPh")}
                aria-invalid={folder.trim() !== "" && !hostFolderOk(folder)} onChange={(e) => { setFolder(e.target.value); setHostError(undefined); }} />
              {folder.trim() !== "" && !hostFolderOk(folder) ? <span className="field-error" data-testid="hire-host-folder-error">{tr("hire.folderBad")}</span> : null}
            </label>
            {accountPicker}
            {claude ? <label>{tr("hire.model")}
              <select data-testid="hire-host-model" value={hostModel ?? claude.defaultModel} onChange={(e) => setHostModel(claude.models.includes(e.target.value) ? e.target.value : claude.defaultModel)}>
                {claude.models.map((m) => <option key={m} value={m}>{m === claude.defaultModel ? tr("hire.recommended", { model: modelLabel(m) }) : modelLabel(m)}</option>)}
              </select>
            </label> : null}
          </> : null}
        </fieldset>
      ) : null}
      {host ? null : <>
      {noProvider ? <p className="notice warn" role="status" data-testid="hire-no-provider">{rich(tr("hire.noProvider"), { link: onOpenSettings ? <button type="button" className="link" data-testid="hire-settings-link" onClick={onOpenSettings}>{tr("hire.signInLink")}</button> : tr("hire.signInLink") })}</p> : null}
      {chosen ? (
        <fieldset className="ai-pick" data-testid="hire-provider">
          <legend>{tr("hire.ai")}</legend>
          <div className="ai-cards" role="radiogroup" aria-label={tr("hire.aiGroup")}>
            {known.filter((p) => p.models.length > 0).map((p) => {
              const ok = providers!.some((x) => x.id === p.id);
              return (
                <label key={p.id} className={`ai-card${chosen.id === p.id ? " on" : ""}${ok ? "" : " off"}`} data-testid={`hire-ai-${p.id}`}>
                  <input type="radio" name="hire-ai" value={p.id} checked={chosen.id === p.id} disabled={!ok} onChange={() => pick(providers!.find((x) => x.id === p.id))} />
                  <span className="ai-card-name" {...(chosen.id === p.id ? { "data-testid": "hire-provider-name" } : {})}>{p.name}</span>
                  <span className="ai-card-sub">{ok ? (p.models.length === 1 ? tr("hire.models.one") : tr("hire.models.many", { n: p.models.length }))
                    : onOpenSettings ? <button type="button" className="link" data-testid={`hire-ai-signin-${p.id}`} onClick={onOpenSettings}>{tr("hire.signInFirst")}</button> : tr("hire.signInFirst")}</span>
                </label>
              );
            })}
          </div>
          {known.some((p) => !p.signedIn && p.models.length > 0) ? (
            <p className="hint" data-testid="hire-ai-signin">{rich(tr("hire.aiSignIn", { names: known.filter((p) => !p.signedIn && p.models.length > 0).map((p) => p.name).join(tr("hire.or")) }), { link: onOpenSettings
              ? <button type="button" className="link" data-testid="hire-settings-link" onClick={onOpenSettings}>{tr("hire.signInLinkLower")}</button> : tr("hire.signInLinkLower") })}</p>
          ) : null}
          <ModelSelect className="hire-model-field" caption={tr("hire.model")} testId="hire-model" value={d.model ?? chosen.defaultModel}
            onChange={(v) => set("model", chosen.models.includes(v) ? v : chosen.defaultModel)}
            options={[...chosen.models.map((m) => ({ value: m, label: m === chosen.defaultModel ? tr("hire.recommended", { model: modelLabel(m) }) : modelLabel(m) })),
              ...(chosen.unsupported ?? []).map((m) => ({ value: m, label: tr("hire.notSupported", { model: modelLabel(m) }), disabled: true }))]} />
          <p className="hint" data-testid="hire-provider-note">{tr("hire.providerNote")}</p>
        </fieldset>
      ) : null}
      <div className="hire-row">
        <label>{tr("hire.size")}
          <select data-testid="hire-size" value={d.size} onChange={(e) => set("size", e.target.value === "small" || e.target.value === "large" ? e.target.value : "standard")}>
            {(Object.keys(SIZES) as (keyof typeof SIZES)[]).map((k) => <option key={k} value={k}>{tr(`hire.size.${k}`)}</option>)}
          </select>
        </label>
        {/* HR can't set web access or the browser (B1/B2, D62), so the form doesn't ask: the owner switches them in Profile. */}
        <p className="hint" data-testid="hire-web-note">{tr("hire.webNote")}</p>
      </div>
      </>}
      <label>{tr("hire.skills")}
        <input data-testid="hire-skills" value={d.skills ?? ""} maxLength={LIMITS.skills} placeholder={tr("hire.skillsPh")} onChange={(e) => set("skills", e.target.value)} />
      </label>
      <label>{tr("hire.memory")}
        <textarea data-testid="hire-memory" rows={3} value={d.startingMemory ?? ""} maxLength={LIMITS.startingMemory} placeholder={tr("hire.memoryPh")} onChange={(e) => set("startingMemory", e.target.value)} />
        <span className="counter">{(d.startingMemory ?? "").length}/{LIMITS.startingMemory}</span>
      </label>
      {/* Notes are for HR to read; a host hire has no HR step, so there is nowhere for them to go. */}
      {host ? null : <label>{tr("hire.notes")}
        <textarea data-testid="hire-notes" rows={2} value={d.notes} maxLength={LIMITS.notes} placeholder={tr("hire.notesPh")} onChange={(e) => set("notes", e.target.value)} />
      </label>}
      <div className="form-actions">
        <button type="submit" className="primary" data-testid="hire-submit" disabled={!valid || hiring}>{host ? (hiring ? tr("hire.submitHiring") : tr("hire.submitHost")) : side ? tr("hire.submitSide") : tr("hire.submit")}</button>
        {side || host ? null : <button type="button" data-testid="hire-skip" onClick={onSkip}>{tr("hire.skip")}</button>}
        <button type="button" data-testid="hire-cancel" onClick={onCancel}>{tr("common.cancel")}</button>
      </div>
      {hostError ? <p className="error" role="alert" data-testid="hire-host-error">{hostError}</p> : null}
      {side && valid && !host ? (
        <details className="hire-preview" data-testid="hire-preview"><summary>{tr("hire.preview")}</summary><pre>{hirePrompt(d)}</pre></details>
      ) : null}
      {!valid ? <p className="hint" data-testid="hire-why">{host && name !== "" && d.role.trim() !== "" && !hostFolderOk(folder) ? tr("hire.why.folder") : name === "" || d.role.trim() === ""
        ? tr("hire.why.missing", { what: tr(name === "" && d.role.trim() === "" ? "hire.why.nameRole" : name === "" ? "hire.why.name" : "hire.why.role"), or: tr(side ? "hire.why.orSide" : "hire.why.orPlain") })
        : tr("hire.why.fix")}</p> : null}
    </form>
  );
}
