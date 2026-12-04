import { useState, type FormEvent } from "react";
import { AGENT_NAME_PATTERN, type CreateAgentBody } from "./contract";
import { createErrorText } from "./formError";
import { ApiError } from "./api";
import { EMPTY_PROFILE, ProfileFields, profileTooLong, type ProfileDraft } from "./ProfileFields";
import type { AgentProfile } from "./contract";

// Choices stay within the server's lower bounds (0.25 CPU, 256 MB); the server refuses anything
// above what the host can give. Leaving both on "default" sends no resources (1 CPU, 2 GB).
const CPU_CHOICES = [0.5, 1, 2, 4, 8] as const;
const MEMORY_CHOICES = [512, 1024, 2048, 4096, 8192] as const;
const DEFAULT_CPUS = 1;
const DEFAULT_MEMORY_MB = 2048;
const memLabel = (mb: number) => (mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`);

export function CreateAgentForm({ providers, onCreate, onCancel }: { providers: readonly { id: string; label: string; ready?: boolean }[]; onCreate: (body: CreateAgentBody) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const usable = providers.filter((p) => p.ready !== false);
  const providerId = chosen !== undefined && usable.some((p) => p.id === chosen) ? chosen : usable[0]?.id ?? "";
  const [cpus, setCpus] = useState("");
  const [memoryMb, setMemoryMb] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [errorField, setErrorField] = useState<keyof AgentProfile | undefined>(undefined);
  const [profile, setProfile] = useState<ProfileDraft>(EMPTY_PROFILE);
  const valid = AGENT_NAME_PATTERN.test(name) && providerId !== "" && profileTooLong(profile) === undefined;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(undefined);
    setErrorField(undefined);
    const filled = Object.fromEntries(Object.entries(profile).filter(([, v]) => v.trim() !== "")) as Partial<AgentProfile>;
    const body: CreateAgentBody = {
      name, providerId,
      ...(cpus === "" && memoryMb === "" ? {} : { resources: { cpus: cpus === "" ? DEFAULT_CPUS : Number(cpus), memoryMb: memoryMb === "" ? DEFAULT_MEMORY_MB : Number(memoryMb) } }),
      ...(Object.keys(filled).length > 0 ? { profile: filled } : {}),
    };
    try { await onCreate(body); }
    catch (err) { setError(createErrorText(err, "agent")); setErrorField(err instanceof ApiError ? err.field : undefined); }
    finally { setBusy(false); }
  }
  return (
    <form className="create-form" onSubmit={(e) => void submit(e)} aria-label="Create agent">
      <h1>New agent</h1>
      <label>Name
        <input data-testid="agent-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </label>
      {name.length > 0 && !valid ? <p data-testid="agent-name-hint" className="hint">Use 1 to 40 letters, digits, spaces, dashes or underscores.</p> : null}
      <label>Provider
        <select data-testid="agent-provider" value={providerId} onChange={(e) => setChosen(e.target.value)}>
          {providers.map((p) => <option key={p.id} value={p.id} disabled={p.ready === false}>{p.ready === false ? `${p.label} (sign-in needed)` : p.label}</option>)}
        </select>
      </label>
      <ProfileFields value={profile} onChange={setProfile} errorField={errorField} collapseInstructions />
      <details className="resources" data-testid="agent-resources-section">
        <summary>Resources (optional)</summary>
        <label>CPU
          <select data-testid="agent-cpus" value={cpus} onChange={(e) => setCpus(e.target.value)}>
            <option value="">Default (1 CPU)</option>
            {CPU_CHOICES.map((c) => <option key={c} value={String(c)}>{c} {c === 1 ? "CPU" : "CPUs"}</option>)}
          </select>
        </label>
        <label>Memory
          <select data-testid="agent-memory" value={memoryMb} onChange={(e) => setMemoryMb(e.target.value)}>
            <option value="">Default (2 GB)</option>
            {MEMORY_CHOICES.map((m) => <option key={m} value={String(m)}>{memLabel(m)}</option>)}
          </select>
        </label>
      </details>
      {providers.length > 0 && usable.length === 0 ? <p data-testid="no-ready-provider" className="hint">No provider is signed in yet. Run <code>./orcie setup</code> to sign in.</p> : null}
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="agent-create" disabled={!valid || busy} onClick={() => void submit()}>Create</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
