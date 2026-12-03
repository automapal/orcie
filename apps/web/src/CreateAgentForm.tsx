import { useState, type FormEvent } from "react";
import { AGENT_NAME_PATTERN, type CreateAgentBody } from "./contract";
import { createErrorText } from "./formError";

export function CreateAgentForm({ providers, onCreate, onCancel }: { providers: readonly { id: string; label: string; ready?: boolean }[]; onCreate: (body: CreateAgentBody) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const usable = providers.filter((p) => p.ready !== false);
  const providerId = chosen !== undefined && usable.some((p) => p.id === chosen) ? chosen : usable[0]?.id ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const valid = AGENT_NAME_PATTERN.test(name) && providerId !== "";

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(undefined);
    try { await onCreate({ name, providerId }); }
    catch (err) { setError(createErrorText(err, "agent")); }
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
      {providers.length > 0 && usable.length === 0 ? <p data-testid="no-ready-provider" className="hint">No provider is signed in yet. Run <code>npm run setup</code> to sign in.</p> : null}
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="agent-create" disabled={!valid || busy} onClick={() => void submit()}>Create</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
