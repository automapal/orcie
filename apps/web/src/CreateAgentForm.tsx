import { useState, type FormEvent } from "react";
import { AGENT_NAME_PATTERN, type CreateAgentBody } from "./contract";
import { createErrorText } from "./formError";

// Providers the server has registered. Only the test provider exists until the Claude provider lands.
export const PROVIDERS: readonly { id: string; label: string }[] = [{ id: "fake", label: "Echo (test provider)" }];

export function CreateAgentForm({ onCreate, onCancel }: { onCreate: (body: CreateAgentBody) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [providerId, setProviderId] = useState(PROVIDERS[0]!.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const valid = AGENT_NAME_PATTERN.test(name);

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
        <select data-testid="agent-provider" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="agent-create" disabled={!valid || busy} onClick={() => void submit()}>Create</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
