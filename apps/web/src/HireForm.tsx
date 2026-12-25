// The hire wizard (lead, 2026-12-04): a guided form that writes the hire request into HR's DM. It hires nothing itself:
// the owner reads the request in HR's message box and sends it, and HR does the hiring as always (no second way to hire).
// Adapted under D38 from the earlier Orcie "Hire an agent" dialog (name, role, resources, web tools, notes): plain JSX.
import { endpointOptions, pickEndpoint } from "./localModels";
import { ModelSelect } from "./ModelSelect";
import { orgOptions } from "./OrgTreeList";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { closeOnEscape } from "./detailsEscape";
import type { HostTmuxSession, ProviderModels } from "./api";
import type { ProviderAccount } from "./contract";
import { inProviderOrder, signedInFirst } from "./providerOrder";
import { modelLabel } from "./ResourcesDialog";
import { AGENT_NAME_PATTERN, ORG_LIMITS, PROFILE_LIMITS, type HirePlanView } from "./contract";
import { ApiError, SignedOutError } from "./api";
import { t, useT, type TKey } from "./i18n";
import { lanPowerText } from "./notEncrypted";
import { rich } from "./i18n/rich";
import { formatDate } from "./i18n/dates";

/** D114: a hire that runs Claude Code on the owner's Mac. The owner makes it directly (HR's hire tool never makes one). */
export interface HostHire {
  name: string; folder: string; model?: string | undefined; providerAccountId?: string | undefined;
  role: string; skills: string; startingMemory: string;
  /** For the org chart, set right after the hire: team, who it reports to (an agent name, "" for you), what it is for. */
  team: string; managerName: string; purpose: string;
}

/** #195: link a new host agent to a tmux session already running on the owner's Mac. The server post is {name, session, model?}. [automapal-orcie-fe-4] */
export interface HostLinkHire {
  name: string; session: string; model?: string | undefined;
  /** Optional profile/org fields, applied after the link with PATCH /api/agents/:id. */
  role: string; skills: string; startingMemory: string;
  team: string; managerName: string; purpose: string;
}

/** D114: the plain sentence for a refused host hire. */
export function hostHireErrorText(e: unknown): string {
  // #671 [automapal-orcie-fe-2]: a host hire over the home-network address is owner power (403 lan_owner_power): say why and where instead.
  const lan = lanPowerText(e); if (lan !== undefined) return lan;
  const code = e instanceof ApiError ? e.code : undefined;
  const key = `hire.err.${code}` as TKey;
  return t(code !== undefined && HOST_ERRORS.includes(code) ? key : "hire.err.default");
}
const HOST_ERRORS: readonly string[] = ["folder_not_absolute", "folder_missing", "folder_outside_home", "folder_is_home", "folder_in_data", "folder_unsafe",
  "host_agents_unavailable", "host_agents_off", "first_owner_only", "host_claude_only", "host_no_container_options", "name_taken", "provider_not_signed_in", "account_not_for_provider",
  "tmux_session_linked", "tmux_session_gone", "tmux_not_claude", "tmux_folder_shared", "bad_session", "bad_name"];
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
    d.provider?.id === "local" && d.providerAccount ? `Local endpoint: ${d.providerAccount.label}` : "",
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

export function HireForm({ agents, takenNames, loadProviders, loadAccounts, loadTmuxSessions, onOpenSettings, onDone, onSkip, onCancel, side = false, proposal, onHireHost, onLinkHost, onSignedOut, focusKey = 0 }: {
  /** D114: set for an owner while host agents are on. Hires straight away; resolves once the agent exists. */
  onHireHost?: ((h: HostHire) => Promise<void>) | undefined;
  /** #195: set for an owner while host agents are on; links a new host agent to an existing tmux session. */
  onLinkHost?: ((h: HostLinkHire) => Promise<void>) | undefined;
  /** #195: GET /api/host/tmux-sessions; read when "Link an existing tmux session" is chosen. */
  loadTmuxSessions?: (() => Promise<readonly HostTmuxSession[]>) | undefined;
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
  // #224 [automapal-orcie-frontend]: inputs and the submit button point at the text that explains them.
  const nameErr = useId(), folderErr = useId(), whyId = useId(), hostErrId = useId(), purposeCount = useId(), memoryCount = useId();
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
  // #195: "link" links to a tmux session already running on the Mac (onLinkHost given) instead of starting a new one.
  const [where, setWhere] = useState<"container" | "host" | "link">("container");
  const link = where === "link" && onLinkHost !== undefined;
  const newHost = where === "host" && onHireHost !== undefined;
  const host = newHost || link;
  // #474: the account picker is only for agents that run on this Mac (new session); a linked session uses the owner's own Claude. [automapal-orcie-fe-4]
  const accountProvider = newHost ? "claude" : undefined;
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
  // #195: the tmux sessions already running on the Mac, listed when the owner chooses to link one.
  const [sessions, setSessions] = useState<readonly HostTmuxSession[] | undefined>(undefined);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsFail, setSessionsFail] = useState<"host_agents_off" | "generic" | undefined>(undefined);
  const [session, setSession] = useState("");
  const [sessionsTry, setSessionsTry] = useState(0);
  const loadTmuxSessionsRef = useRef(loadTmuxSessions); loadTmuxSessionsRef.current = loadTmuxSessions;
  // Retry was pressed: once that load settles, focus goes to what shows in its place (see focusNext below).
  const retried = useRef(false);
  const focusNext = useRef<"error" | "sessions" | undefined>(undefined);
  useEffect(() => {
    if (!link) { retried.current = false; return; }
    const load = loadTmuxSessionsRef.current;
    if (!load) { setSessions([]); setSessionsLoading(false); setSessionsFail("generic"); return; }
    let live = true;
    setSessionsLoading(true); setSessionsFail(undefined);
    Promise.resolve().then(() => load()).then((list) => {
      if (!live) return;
      setSessions(list); setSessionsLoading(false);
      if (retried.current) { retried.current = false; focusNext.current = "sessions"; }
      setSession((cur) => cur !== "" && list.some((s) => s.name === cur && s.linkedTo === undefined) ? cur : (list.find((s) => s.linkedTo === undefined)?.name ?? ""));
    }, (err) => {
      if (!live) return;
      setSessions(undefined); setSessionsLoading(false);
      if (retried.current) { retried.current = false; focusNext.current = "sessions"; }
      if (err instanceof SignedOutError) { onSignedOutRef.current?.(); return; }
      setSessionsFail(err instanceof ApiError && err.code === "host_agents_off" ? "host_agents_off" : "generic");
    });
    return () => { live = false; };
  }, [link, sessionsTry]);
  const signedInAccounts = accounts.filter((a) => a.signedIn);
  const showAccount = accountProvider !== undefined && accountsFor === accountProvider && signedInAccounts.length >= 2;
  const accountPicker = showAccount ? (
    <label>{tr("hire.account")}
      <select data-testid="hire-account" value={d.providerAccount?.id ?? signedInAccounts[0]?.id ?? ""}
        onChange={(e) => { const a = signedInAccounts.find((x) => x.id === e.target.value); const first = chosen?.byAccount?.[e.target.value]?.models[0]; setD((o) => ({ ...o, providerAccount: a ? { id: a.id, label: a.label } : undefined, ...(first !== undefined ? { model: first } : {}) })); }}>
        {signedInAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
      </select>
    </label>
  ) : null;
  const [folder, setFolder] = useState("");
  const [hostModel, setHostModel] = useState<string | undefined>(undefined);
  const [hiring, setHiring] = useState(false);
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  // Focus after a refused hire (the error) and after Retry (the session list, or what shows instead); both left it on the
  // page body, since the button pressed was disabled or removed. [automapal-orcie-fe]
  const errorRef = useRef<HTMLParagraphElement>(null);
  const sessionsSpot = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (focusNext.current === "error" && errorRef.current) { focusNext.current = undefined; errorRef.current.focus(); }
    else if (focusNext.current === "sessions" && sessionsSpot.current?.isConnected) { focusNext.current = undefined; sessionsSpot.current?.focus(); }
  });
  const claude = known.find((p) => p.id === "claude" && p.models.length > 0);
  const chosen = providers?.find((p) => p.id === d.provider?.id);
  const localId = chosen?.id === "local" ? pickEndpoint(chosen.byAccount, d.providerAccount?.id) : undefined;
  const localEp = localId !== undefined ? chosen?.byAccount?.[localId] : undefined;
  // The model must be one of the endpoint's own; when the endpoint (or its list) changes underneath, follow it.
  const localModel = localEp !== undefined ? (d.model !== undefined && localEp.models.includes(d.model) ? d.model : localEp.models[0]) : undefined;
  useEffect(() => { if (localModel !== undefined && localModel !== d.model) setD((o) => ({ ...o, model: localModel })); }, [localModel, d.model]);
  const noProvider = providers !== undefined && providers.length === 0;
  const name = d.name.trim();
  const nameBad = name !== "" && !AGENT_NAME_PATTERN.test(name);
  const taken = name !== "" && takenNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const linkReady = session !== "" && sessions !== undefined && !sessionsLoading && sessionsFail === undefined;
  const valid = name !== "" && !nameBad && !taken && (link ? d.role.length <= LIMITS.role : d.role.trim() !== "" && d.role.length <= LIMITS.role) && d.purpose.length <= LIMITS.purpose
    && d.team.length <= LIMITS.team && d.notes.length <= LIMITS.notes
    && (d.skills ?? "").length <= LIMITS.skills && (d.startingMemory ?? "").length <= LIMITS.startingMemory
    && (!newHost || hostFolderOk(folder)) && (!link || linkReady);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || hiring) return;
    if (!host) { onDone(hirePrompt(d)); return; }
    setHiring(true); setHostError(undefined);
    try {
      const common = { name, model: claude ? (hostModel ?? claude.defaultModel) : undefined, role: d.role.trim(),
        skills: (d.skills ?? "").trim(), startingMemory: (d.startingMemory ?? "").trim(), team: d.team.trim(), managerName: d.managerName, purpose: d.purpose.trim() };
      if (link) await onLinkHost!({ ...common, session });
      else await onHireHost!({ ...common, folder: folder.trim(), ...(d.providerAccount ? { providerAccountId: d.providerAccount.id } : {}) });
    } catch (err) {
      if (err instanceof SignedOutError) { onSignedOut?.(); return; }
      setHostError(hostHireErrorText(err)); focusNext.current = "error";
      if (link && err instanceof ApiError && (err.code === "tmux_session_gone" || err.code === "tmux_session_linked")) setSessionsTry((n) => n + 1);
    } finally { setHiring(false); }
  }
  return (
    <form className="create-form hire-form" data-testid="hire-form" onSubmit={submit} aria-label={tr("hire.title")}
      // #232 [automapal-orcie-fe]: Escape cancels the form, unless a field inside handled it (an open preview), an IME is composing or a hire is out.
      onKeyDown={(e) => { if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || hiring) return; e.preventDefault(); onCancel(); }}>
      <h1>{side ? tr("hire.titleSide") : tr("hire.title")}</h1>
      <p className="hint">{side ? tr("hire.hintSide") : tr("hire.hint")}</p>
      {proposal ? <p className="notice" role="status" data-testid="hire-plan-from-hr">{tr("hire.fromHr", { time: clock(proposal.at) })}</p> : null}
      {proposal?.plan.notes ? <div className="hire-plan-note" data-testid="hire-plan-note"><span className="label-text">{tr("hire.hrNote")}</span><p>{proposal.plan.notes}</p></div> : null}
      {proposal?.tainted ? <p className="notice warn" role="status" data-testid="hire-plan-tainted">{tr("hire.tainted")}</p> : null}
      <label><span className="label-text">{tr("hire.name")} <span className="req">{tr("hire.required")}</span></span>
        <input ref={nameRef} data-testid="hire-name" value={d.name} maxLength={LIMITS.name} autoComplete="off" placeholder={tr("hire.namePh")} aria-required="true" aria-invalid={nameBad || taken} aria-describedby={[nameBad ? nameErr : "", taken ? `${nameErr}-taken` : ""].join(" ").trim() || undefined} onChange={(e) => set("name", e.target.value)} />
        {nameBad ? <span className="field-error" id={nameErr} data-testid="hire-name-error">{tr("hire.nameBad")}</span> : null}
        {taken ? <span className="field-error" id={`${nameErr}-taken`} data-testid="hire-name-error">{tr("hire.nameTaken")}</span> : null}
      </label>
      <label><span className="label-text">{tr("hire.role")}{link ? null : <> <span className="req">{tr("hire.required")}</span></>}</span>
        <input data-testid="hire-role" aria-required={!link} value={d.role} maxLength={LIMITS.role} placeholder={tr("hire.rolePh")} onChange={(e) => set("role", e.target.value)} />
      </label>
      <label>{tr("hire.purpose")}
        <textarea data-testid="hire-purpose" aria-describedby={purposeCount} rows={3} value={d.purpose} maxLength={LIMITS.purpose} placeholder={tr("hire.purposePh")} onChange={(e) => set("purpose", e.target.value)} />
        <span className="counter" id={purposeCount}>{d.purpose.length}/{LIMITS.purpose}</span>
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
            {onLinkHost ? <label className={`ai-card${where === "link" ? " on" : ""}`} data-testid="hire-where-link">
              <input type="radio" name="hire-where" value="link" checked={where === "link"} onChange={() => { setWhere("link"); setHostError(undefined); }} />
              <span className="ai-card-name">{tr("hire.where.link")}</span>
              <span className="ai-card-sub">{tr("hire.where.linkSub")}</span>
            </label> : null}
          </div>
          {host ? <>
            <p className="notice warn" role="status" data-testid="hire-host-warn">{tr(link ? "hire.linkWarn" : "hire.hostWarn")}</p>
            {link ? (
              sessionsLoading ? <p className="hint" role="status" data-testid="hire-host-sessions-loading">{tr("hire.sessionsLoading")}</p>
              : sessionsFail ? (
                <div role="alert" data-testid="hire-host-sessions-error" tabIndex={-1} ref={(el) => { if (el) sessionsSpot.current = el; }}>
                  <p className="error">{sessionsFail === "host_agents_off" ? hostHireErrorText(new ApiError(409, "host_agents_off")) : tr("hire.sessionsLoadError")}</p>
                  <button type="button" className="link" data-testid="hire-host-sessions-retry" onClick={() => { retried.current = true; setSessionsTry((n) => n + 1); }}>{tr("hire.sessionsRetry")}</button>
                </div>
              ) : sessions && sessions.length === 0 ? <p className="hint" data-testid="hire-host-sessions-empty" tabIndex={-1} ref={(el) => { if (el) sessionsSpot.current = el; }}>{tr("hire.sessionsEmpty")}</p>
              : sessions ? <>
                <label><span className="label-text">{tr("hire.session")} <span className="req">{tr("hire.required")}</span></span>
                  <select data-testid="hire-host-session" ref={(el) => { if (el) sessionsSpot.current = el; }} value={session} onChange={(e) => { setSession(e.target.value); setHostError(undefined); }}>
                    <option value="">{tr("hire.sessionPick")}</option>
                    {sessions.map((x) => {
                      const agent = x.linkedTo !== undefined ? agents.find((a) => a.id === x.linkedTo)?.name ?? x.linkedTo : undefined;
                      return <option key={x.name} value={x.name} disabled={x.linkedTo !== undefined}>{x.linkedTo !== undefined ? (agent ? tr("hire.sessionLinked", { session: x.name, agent }) : tr("hire.sessionLinkedUnknown", { session: x.name })) : `${x.name} — ${x.folder || x.command}`}</option>;
                    })}
                  </select>
                </label>
                {sessions.every((x) => x.linkedTo !== undefined) ? <p className="hint" data-testid="hire-host-sessions-linked">{tr("hire.sessionsAllLinked")}</p> : null}
              </> : null
            ) : <>
              <label><span className="label-text">{tr("hire.folder")} <span className="req">{tr("hire.required")}</span></span>
                <input data-testid="hire-host-folder" value={folder} maxLength={FOLDER_MAX} autoComplete="off" spellCheck={false} placeholder={tr("hire.folderPh")}
                  aria-invalid={folder.trim() !== "" && !hostFolderOk(folder)} aria-describedby={folder.trim() !== "" && !hostFolderOk(folder) ? folderErr : undefined} onChange={(e) => { setFolder(e.target.value); setHostError(undefined); }} />
                {folder.trim() !== "" && !hostFolderOk(folder) ? <span className="field-error" id={folderErr} data-testid="hire-host-folder-error">{tr("hire.folderBad")}</span> : null}
              </label>
              {accountPicker}
            </>}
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
          {chosen.id === "local" && chosen.byAccount !== undefined && Object.keys(chosen.byAccount).length >= 2 ? (
            <label>{tr("local.endpoint")}
              <select data-testid="hire-local-endpoint" value={localId ?? ""}
                onChange={(e) => { const v = e.target.value; const e2 = chosen.byAccount?.[v]; setD((o) => ({ ...o, providerAccount: e2 ? { id: v, label: e2.label } : undefined, ...(e2?.models[0] !== undefined ? { model: e2.models[0] } : {}) })); }}>
                {Object.entries(chosen.byAccount).map(([id, e2]) => <option key={id} value={id}>{e2.label}</option>)}
              </select>
            </label>
          ) : null}
          <ModelSelect className="hire-model-field" caption={tr("hire.model")} testId="hire-model" value={localModel ?? d.model ?? chosen.defaultModel}
            onChange={(v) => set("model", (localEp ?? chosen).models.includes(v) ? v : (localEp ?? chosen).models[0] ?? chosen.defaultModel)}
            options={localEp !== undefined ? endpointOptions(localEp, tr) : [...chosen.models.map((m) => ({ value: m, label: m === chosen.defaultModel ? tr("hire.recommended", { model: modelLabel(m) }) : modelLabel(m) })),
              ...(chosen.unsupported ?? []).map((m) => ({ value: m, label: tr("hire.notSupported", { model: modelLabel(m) }), disabled: true }))]} />
          {localEp !== undefined ? <p className="hint" data-testid="hire-local-usage">{tr("local.usage")}</p> : null}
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
        <textarea data-testid="hire-memory" aria-describedby={memoryCount} rows={3} value={d.startingMemory ?? ""} maxLength={LIMITS.startingMemory} placeholder={tr("hire.memoryPh")} onChange={(e) => set("startingMemory", e.target.value)} />
        <span className="counter" id={memoryCount}>{(d.startingMemory ?? "").length}/{LIMITS.startingMemory}</span>
      </label>
      {/* Notes are for HR to read; a host hire has no HR step, so there is nowhere for them to go. */}
      {host ? null : <label>{tr("hire.notes")}
        <textarea data-testid="hire-notes" rows={2} value={d.notes} maxLength={LIMITS.notes} placeholder={tr("hire.notesPh")} onChange={(e) => set("notes", e.target.value)} />
      </label>}
      {hostError ? <p className="error" role="alert" id={hostErrId} data-testid="hire-host-error" tabIndex={-1} ref={errorRef}>{hostError}</p> : null}
      {/* #243 [automapal-orcie-frontend]: while the hire is out the pressed button keeps focus (aria-disabled; submit() ignores a
          second press), Skip and Cancel do nothing, and a refused hire describes the button with its error. */}
      <div className="form-actions">
        <button type="submit" className="primary" data-testid="hire-submit" disabled={!valid} aria-disabled={hiring} aria-describedby={[!valid ? whyId : "", hostError ? hostErrId : ""].join(" ").trim() || undefined}>{host ? (hiring ? tr("hire.submitHiring") : link ? tr("hire.submitLink") : tr("hire.submitHost")) : side ? tr("hire.submitSide") : tr("hire.submit")}</button>
        {side || host ? null : <button type="button" data-testid="hire-skip" aria-disabled={hiring} onClick={() => { if (!hiring) onSkip(); }}>{tr("hire.skip")}</button>}
        <button type="button" data-testid="hire-cancel" aria-disabled={hiring} onClick={() => { if (!hiring) onCancel(); }}>{tr("common.cancel")}</button>
      </div>
      {side && valid && !host ? (
        <details className="hire-preview" data-testid="hire-preview" onKeyDown={closeOnEscape}><summary>{tr("hire.preview")}</summary><pre>{hirePrompt(d)}</pre></details>
      ) : null}
      {!valid ? <p className="hint" id={whyId} data-testid="hire-why">{newHost && name !== "" && d.role.trim() !== "" && !hostFolderOk(folder) ? tr("hire.why.folder")
        : link && name !== "" && session === "" ? tr("hire.why.session")
        : name === "" || (!link && d.role.trim() === "")
          ? tr("hire.why.missing", { what: tr(name === "" && !link && d.role.trim() === "" ? "hire.why.nameRole" : name === "" ? "hire.why.name" : "hire.why.role"), or: tr(side ? "hire.why.orSide" : "hire.why.orPlain") })
          : tr("hire.why.fix")}</p> : null}
    </form>
  );
}
