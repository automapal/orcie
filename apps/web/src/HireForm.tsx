// The hire wizard (lead, 2026-12-04): a guided form that writes the hire request into HR's DM. It hires nothing itself:
// the owner reads the request in HR's message box and sends it, and HR does the hiring as always (no second way to hire).
// Adapted under D38 from the earlier Orcie "Hire an agent" dialog (name, role, resources, web tools, notes): plain JSX.
import { ModelSelect } from "./ModelSelect";
import { orgOptions } from "./OrgTreeList";
import { useEffect, useState, type FormEvent } from "react";
import type { ProviderModels } from "./api";
import { modelLabel } from "./ResourcesDialog";
import { AGENT_NAME_PATTERN, ORG_LIMITS, PROFILE_LIMITS, type HirePlanView } from "./contract";
import { ApiError, SignedOutError } from "./api";

/** D114: a hire that runs Claude Code on the owner's Mac. The owner makes it directly (HR's hire tool never makes one). */
export interface HostHire {
  name: string; folder: string; model?: string | undefined;
  role: string; skills: string; startingMemory: string;
  /** For the org chart, set right after the hire: team, who it reports to (an agent name, "" for you), what it is for. */
  team: string; managerName: string; purpose: string;
}

/** D114: the plain sentence for a refused host hire. */
export function hostHireErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  switch (code) {
    case "folder_not_absolute": return "Give the full folder path, starting with / or ~/.";
    case "folder_missing": return "That folder doesn't exist on this Mac. Create it first, or pick another.";
    case "folder_outside_home": return "The folder must be inside your home folder.";
    case "folder_is_home": return "Pick a folder inside your home folder, not the home folder itself.";
    case "folder_in_data": return "That folder is inside Orcie's own data. Pick another.";
    case "folder_unsafe": return "Pick a folder outside ~/Library, ~/Applications and hidden folders (names starting with a dot): files there can run as you later.";
    case "host_agents_unavailable": return "Host agents need Orcie running on your own Mac, so this server install can't hire one.";
    case "host_agents_off": return "Host agents are off. Turn them on under Settings → Safety first.";
    case "first_owner_only": return "Only the first owner of this Orcie can hire an agent on this Mac.";
    case "host_claude_only": return "An agent on this Mac runs on Claude only.";
    case "host_no_container_options": return "An agent on this Mac has no size, web access or browser to set.";
    case "name_taken": return "An agent already has that name.";
    case "provider_not_signed_in": return "Claude isn't signed in on this Orcie. Sign in under Settings → AI providers first.";
    default: return "The hire didn't work. Try again.";
  }
}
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
export const hireProviders = (all: readonly ProviderModels[]): ProviderModels[] => all.filter((p) => p.signedIn && p.models.length > 0);

/** The time of a plan, for "HR filled this in at 10:42". */
const clock = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function HireForm({ agents, takenNames, loadProviders, onOpenSettings, onDone, onSkip, onCancel, side = false, proposal, onHireHost, onSignedOut }: {
  /** D114: set for an owner while host agents are on. Hires straight away; resolves once the agent exists. */
  onHireHost?: ((h: HostHire) => Promise<void>) | undefined;
  onSignedOut?: (() => void) | undefined;
  /** HR's latest proposed plan (propose_plan). Each new one fills the fields HR gave; the owner can still edit them all. */
  proposal?: HirePlanView | undefined;
  /** The onboarding window (legacy parity): the plan sits beside HR's chat and Send posts it to HR straight away. */
  side?: boolean;
  /** `org` puts "Reports to" in the org chart's order, indented (owner request, 2026-12-16). */
  agents: readonly { id: string; name: string; org?: { manager?: unknown } | undefined }[];
  takenNames: readonly string[];
  /** P0: GET /api/models. The provider step shows only when more than one provider is signed in. */
  loadProviders?: (() => Promise<readonly ProviderModels[]>) | undefined;
  onOpenSettings?: (() => void) | undefined;
  /** Gets the request text; the app opens HR's DM with it in the message box. */
  onDone: (prompt: string) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<HireDraft>({ name: "", role: "", purpose: "", team: "", managerName: "", size: "standard", notes: "" });
  const set = <K extends keyof HireDraft>(k: K, v: HireDraft[K]) => setD((o) => ({ ...o, [k]: v }));
  // undefined while loading or when the list couldn't be read (the request then names no provider, as before P0).
  const [providers, setProviders] = useState<ProviderModels[] | undefined>(undefined);
  // Every provider this Orcie knows, signed in or not, so the owner sees the choice (and how to unlock one) up front.
  const [known, setKnown] = useState<readonly ProviderModels[]>([]);
  const pick = (p: ProviderModels | undefined) => setD((o) => ({ ...o, provider: p ? { id: p.id, name: p.name } : undefined, model: p?.defaultModel }));
  useEffect(() => {
    if (!loadProviders) return;
    let live = true;
    loadProviders().then((all) => { if (!live) return; const ok = hireProviders(all); setKnown(all); setProviders(ok); pick(ok[0]); }, () => undefined);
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
      await onHireHost!({ name, folder: folder.trim(), model: claude ? (hostModel ?? claude.defaultModel) : undefined, role: d.role.trim(),
        skills: (d.skills ?? "").trim(), startingMemory: (d.startingMemory ?? "").trim(), team: d.team.trim(), managerName: d.managerName, purpose: d.purpose.trim() });
    } catch (err) {
      if (err instanceof SignedOutError) { onSignedOut?.(); return; }
      setHostError(hostHireErrorText(err));
    } finally { setHiring(false); }
  }
  return (
    <form className="create-form hire-form" data-testid="hire-form" onSubmit={submit} aria-label="Hire an agent">
      <h1>{side ? "Agent plan" : "Hire an agent"}</h1>
      <p className="hint">{side
        ? "Fill in the plan and send it to HR, in the chat beside it. HR asks about anything missing, then hires. You can also just tell HR what you need in the chat."
        : "HR does the hiring. Fill this in and HR gets a clear request: you'll see it in HR's message box to check before you send it."}</p>
      {proposal ? <p className="notice" role="status" data-testid="hire-plan-from-hr">HR filled this in at {clock(proposal.at)}. Change anything before you send it.</p> : null}
      {proposal?.plan.notes ? <div className="hire-plan-note" data-testid="hire-plan-note"><span className="label-text">HR's note</span><p>{proposal.plan.notes}</p></div> : null}
      {proposal?.tainted ? <p className="notice warn" role="status" data-testid="hire-plan-tainted">HR wrote this plan after reading something from outside (a web page, a file or someone else's message). Check every field, especially the starting memory, before you send it.</p> : null}
      <label><span className="label-text">Name <span className="req">(required)</span></span>
        <input data-testid="hire-name" value={d.name} maxLength={LIMITS.name} autoComplete="off" placeholder="e.g. Ada" aria-invalid={nameBad || taken} onChange={(e) => set("name", e.target.value)} />
        {nameBad ? <span className="field-error" data-testid="hire-name-error">Use letters, digits, spaces, - and _ only, up to 40.</span> : null}
        {taken ? <span className="field-error" data-testid="hire-name-error">An agent already has that name.</span> : null}
      </label>
      <label><span className="label-text">Role <span className="req">(required)</span></span>
        <input data-testid="hire-role" value={d.role} maxLength={LIMITS.role} placeholder="e.g. Backend engineer" onChange={(e) => set("role", e.target.value)} />
      </label>
      <label>What is it for?
        <textarea data-testid="hire-purpose" rows={3} value={d.purpose} maxLength={LIMITS.purpose} placeholder="What should it work on, and what does good work look like?" onChange={(e) => set("purpose", e.target.value)} />
        <span className="counter">{d.purpose.length}/{LIMITS.purpose}</span>
      </label>
      <div className="hire-row">
        <label>Team <input data-testid="hire-team" value={d.team} maxLength={LIMITS.team} placeholder="optional" onChange={(e) => set("team", e.target.value)} /></label>
        <label>Reports to
          <select data-testid="hire-manager" value={d.managerName} onChange={(e) => set("managerName", e.target.value)}>
            <option value="">You</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.name}>{o.label}</option>)}
          </select>
        </label>
      </div>
      {onHireHost ? (
        <fieldset className="ai-pick" data-testid="hire-where">
          <legend>Where it runs</legend>
          <div className="ai-cards" role="radiogroup" aria-label="Where it runs">
            <label className={`ai-card${where === "container" ? " on" : ""}`} data-testid="hire-where-container">
              <input type="radio" name="hire-where" value="container" checked={where === "container"} onChange={() => { setWhere("container"); setHostError(undefined); }} />
              <span className="ai-card-name">Its own container</span>
              <span className="ai-card-sub">HR hires it</span>
            </label>
            <label className={`ai-card${where === "host" ? " on" : ""}`} data-testid="hire-where-host">
              <input type="radio" name="hire-where" value="host" checked={where === "host"} onChange={() => { setWhere("host"); setHostError(undefined); }} />
              <span className="ai-card-name">Run on this Mac</span>
              <span className="ai-card-sub">Claude Code, as you</span>
            </label>
          </div>
          {host ? <>
            <p className="notice warn" role="status" data-testid="hire-host-warn">It runs as you, in the folder you pick, with your files and programs and no container. You hire it here directly, not through HR.</p>
            <label><span className="label-text">Folder <span className="req">(required)</span></span>
              <input data-testid="hire-host-folder" value={folder} maxLength={FOLDER_MAX} autoComplete="off" spellCheck={false} placeholder="e.g. ~/projects/site"
                aria-invalid={folder.trim() !== "" && !hostFolderOk(folder)} onChange={(e) => { setFolder(e.target.value); setHostError(undefined); }} />
              {folder.trim() !== "" && !hostFolderOk(folder) ? <span className="field-error" data-testid="hire-host-folder-error">Start with / or ~/, for a folder inside your home folder.</span> : null}
            </label>
            {claude ? <label>Model
              <select data-testid="hire-host-model" value={hostModel ?? claude.defaultModel} onChange={(e) => setHostModel(claude.models.includes(e.target.value) ? e.target.value : claude.defaultModel)}>
                {claude.models.map((m) => <option key={m} value={m}>{modelLabel(m)}{m === claude.defaultModel ? " (recommended)" : ""}</option>)}
              </select>
            </label> : null}
          </> : null}
        </fieldset>
      ) : null}
      {host ? null : <>
      {noProvider ? <p className="notice warn" role="status" data-testid="hire-no-provider">No AI provider is signed in, so HR will refuse the hire. {onOpenSettings ? <button type="button" className="link" data-testid="hire-settings-link" onClick={onOpenSettings}>Sign in under Settings</button> : "Sign in under Settings"} first.</p> : null}
      {chosen ? (
        <fieldset className="ai-pick" data-testid="hire-provider">
          <legend>Which AI it runs on</legend>
          <div className="ai-cards" role="radiogroup" aria-label="AI provider">
            {known.filter((p) => p.models.length > 0).map((p) => {
              const ok = providers!.some((x) => x.id === p.id);
              return (
                <label key={p.id} className={`ai-card${chosen.id === p.id ? " on" : ""}${ok ? "" : " off"}`} data-testid={`hire-ai-${p.id}`}>
                  <input type="radio" name="hire-ai" value={p.id} checked={chosen.id === p.id} disabled={!ok} onChange={() => pick(providers!.find((x) => x.id === p.id))} />
                  <span className="ai-card-name" {...(chosen.id === p.id ? { "data-testid": "hire-provider-name" } : {})}>{p.name}</span>
                  <span className="ai-card-sub">{ok ? `${p.models.length} ${p.models.length === 1 ? "model" : "models"}` : "Not signed in"}</span>
                </label>
              );
            })}
          </div>
          {known.some((p) => !p.signedIn && p.models.length > 0) ? (
            <p className="hint" data-testid="hire-ai-signin">To hire on {known.filter((p) => !p.signedIn && p.models.length > 0).map((p) => p.name).join(" or ")}, {onOpenSettings
              ? <button type="button" className="link" data-testid="hire-settings-link" onClick={onOpenSettings}>sign in under Settings</button> : "sign in under Settings"} first.</p>
          ) : null}
          <ModelSelect className="hire-model-field" caption="Model" testId="hire-model" value={d.model ?? chosen.defaultModel}
            onChange={(v) => set("model", chosen.models.includes(v) ? v : chosen.defaultModel)}
            options={[...chosen.models.map((m) => ({ value: m, label: `${modelLabel(m)}${m === chosen.defaultModel ? " (recommended)" : ""}` })),
              ...(chosen.unsupported ?? []).map((m) => ({ value: m, label: `${modelLabel(m)} (not supported yet)`, disabled: true }))]} />
          <p className="hint" data-testid="hire-provider-note">The AI and its model can both change later, under Manage → Resources and model.</p>
        </fieldset>
      ) : null}
      <div className="hire-row">
        <label>Size
          <select data-testid="hire-size" value={d.size} onChange={(e) => set("size", e.target.value === "small" || e.target.value === "large" ? e.target.value : "standard")}>
            {(Object.keys(SIZES) as (keyof typeof SIZES)[]).map((k) => <option key={k} value={k}>{SIZES[k]}</option>)}
          </select>
        </label>
        {/* HR can't set web access or the browser (B1/B2, D62), so the form doesn't ask: the owner switches them in Profile. */}
        <p className="hint" data-testid="hire-web-note">Web access and its own browser are yours to switch, in its Profile after the hire.</p>
      </div>
      </>}
      <label>Skills
        <input data-testid="hire-skills" value={d.skills ?? ""} maxLength={LIMITS.skills} placeholder="optional, e.g. TypeScript, code review" onChange={(e) => set("skills", e.target.value)} />
      </label>
      <label>Starting memory
        <textarea data-testid="hire-memory" rows={3} value={d.startingMemory ?? ""} maxLength={LIMITS.startingMemory} placeholder="optional: background it should know from day one (people, projects, how you like things)" onChange={(e) => set("startingMemory", e.target.value)} />
        <span className="counter">{(d.startingMemory ?? "").length}/{LIMITS.startingMemory}</span>
      </label>
      {/* Notes are for HR to read; a host hire has no HR step, so there is nowhere for them to go. */}
      {host ? null : <label>Anything else
        <textarea data-testid="hire-notes" rows={2} value={d.notes} maxLength={LIMITS.notes} placeholder="optional: tools, skills, people it works with" onChange={(e) => set("notes", e.target.value)} />
      </label>}
      <div className="form-actions">
        <button type="submit" className="primary" data-testid="hire-submit" disabled={!valid || hiring}>{host ? (hiring ? "Hiring…" : "Hire it on this Mac") : side ? "Send the plan to HR" : "Write the request to HR"}</button>
        {side || host ? null : <button type="button" data-testid="hire-skip" onClick={onSkip}>Just talk to HR</button>}
        <button type="button" data-testid="hire-cancel" onClick={onCancel}>Cancel</button>
      </div>
      {hostError ? <p className="error" role="alert" data-testid="hire-host-error">{hostError}</p> : null}
      {side && valid && !host ? (
        <details className="hire-preview" data-testid="hire-preview"><summary>What HR gets</summary><pre>{hirePrompt(d)}</pre></details>
      ) : null}
      {!valid ? <p className="hint" data-testid="hire-why">{host && name !== "" && d.role.trim() !== "" && !hostFolderOk(folder) ? "To hire it on this Mac, give it a folder." : name === "" || d.role.trim() === "" ? `To write the request, give it ${name === "" && d.role.trim() === "" ? "a name and a role" : name === "" ? "a name" : "a role"}. ${side ? "Or describe what you need to HR in the chat." : "Or press \"Just talk to HR\" and describe what you need in your own words."}` : "Fix the field marked in red to write the request."}</p> : null}
    </form>
  );
}
