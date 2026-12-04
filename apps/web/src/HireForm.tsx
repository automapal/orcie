// The hire wizard (lead, 2026-12-04): a guided form that writes the hire request into HR's DM. It hires nothing itself:
// the owner reads the request in HR's message box and sends it, and HR does the hiring as always (no second way to hire).
// Adapted under D38 from the earlier Orcie "Hire an agent" dialog (name, role, resources, web tools, notes): plain JSX.
import { useState, type FormEvent } from "react";
import { AGENT_NAME_PATTERN, ORG_LIMITS, PROFILE_LIMITS } from "./contract";

export interface HireDraft {
  name: string; role: string; purpose: string; team: string; managerName: string;
  size: "small" | "standard" | "large"; web: boolean; notes: string;
}
export const SIZES = { small: "Small · 1 CPU, 2 GB", standard: "Standard · 2 CPUs, 4 GB", large: "Large · 4 CPUs, 8 GB" } as const;
// The contract limits exactly (QA on b10b5cd), so anything HR would refuse is caught here: role as the profile role, team as
// the org team, and what it is for as the org responsibilities.
const LIMITS = { name: 40, role: PROFILE_LIMITS.role, purpose: ORG_LIMITS.responsibilities, team: ORG_LIMITS.team, notes: 1000 } as const;

/** The request HR reads. One field per line, so HR can map each to the hire it makes. */
export function hirePrompt(d: HireDraft): string {
  const line = (k: string, v: string) => (v.trim() ? `${k}: ${v.trim().replace(/\s+/g, " ")}` : "");
  return [
    `Please hire an agent named ${d.name.trim()}.`,
    line("Role", d.role),
    line("What it is for", d.purpose),
    line("Team", d.team),
    line("Reports to", d.managerName),
    `Size: ${SIZES[d.size]}`,
    `Web access: ${d.web ? "yes" : "no"}`,
    line("Anything else", d.notes),
  ].filter(Boolean).join("\n");
}

export function HireForm({ agents, takenNames, onDone, onSkip, onCancel }: {
  agents: readonly { id: string; name: string }[];
  takenNames: readonly string[];
  /** Gets the request text; the app opens HR's DM with it in the message box. */
  onDone: (prompt: string) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<HireDraft>({ name: "", role: "", purpose: "", team: "", managerName: "", size: "standard", web: false, notes: "" });
  const set = <K extends keyof HireDraft>(k: K, v: HireDraft[K]) => setD((o) => ({ ...o, [k]: v }));
  const name = d.name.trim();
  const nameBad = name !== "" && !AGENT_NAME_PATTERN.test(name);
  const taken = name !== "" && takenNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const valid = name !== "" && !nameBad && !taken && d.role.trim() !== "" && d.role.length <= LIMITS.role && d.purpose.length <= LIMITS.purpose
    && d.team.length <= LIMITS.team && d.notes.length <= LIMITS.notes;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) onDone(hirePrompt(d));
  }
  return (
    <form className="create-form hire-form" data-testid="hire-form" onSubmit={submit} aria-label="Hire an agent">
      <h1>Hire an agent</h1>
      <p className="hint">HR does the hiring. Fill this in and HR gets a clear request: you'll see it in HR's message box to check before you send it.</p>
      <label>Name
        <input data-testid="hire-name" value={d.name} maxLength={LIMITS.name} autoComplete="off" placeholder="e.g. Ada" aria-invalid={nameBad || taken} onChange={(e) => set("name", e.target.value)} />
        {nameBad ? <span className="field-error" data-testid="hire-name-error">Use letters, digits, spaces, - and _ only, up to 40.</span> : null}
        {taken ? <span className="field-error" data-testid="hire-name-error">An agent already has that name.</span> : null}
      </label>
      <label>Role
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
            {agents.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
          </select>
        </label>
      </div>
      <div className="hire-row">
        <label>Size
          <select data-testid="hire-size" value={d.size} onChange={(e) => set("size", e.target.value === "small" || e.target.value === "large" ? e.target.value : "standard")}>
            {(Object.keys(SIZES) as (keyof typeof SIZES)[]).map((k) => <option key={k} value={k}>{SIZES[k]}</option>)}
          </select>
        </label>
        <label className="check-row"><input type="checkbox" data-testid="hire-web" checked={d.web} onChange={(e) => set("web", e.target.checked)} /> Web access (browse websites)</label>
      </div>
      <label>Anything else
        <textarea data-testid="hire-notes" rows={2} value={d.notes} maxLength={LIMITS.notes} placeholder="optional: tools, skills, people it works with" onChange={(e) => set("notes", e.target.value)} />
      </label>
      <div className="form-actions">
        <button type="submit" className="primary" data-testid="hire-submit" disabled={!valid}>Write the request to HR</button>
        <button type="button" data-testid="hire-skip" onClick={onSkip}>Just talk to HR</button>
        <button type="button" data-testid="hire-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
