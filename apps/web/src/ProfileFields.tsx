import { PROFILE_LIMITS, type AgentProfile } from "./contract";
import { profileLength } from "./api";

export type ProfileDraft = { role: string; description: string; instructions: string };
export const EMPTY_PROFILE: ProfileDraft = { role: "", description: "", instructions: "" };

const LABEL: Readonly<Record<keyof AgentProfile, string>> = { role: "Role", description: "Short description", instructions: "Standing instructions" };
const HINT: Readonly<Record<keyof AgentProfile, string>> = {
  role: "A few words: what it does. Shown next to its name.",
  description: "One sentence other agents and people see when they look it up.",
  instructions: "Most agents need none: they learn the job from your messages. Use this only for rules that always apply. Plain text; it never gives the agent extra tools or permissions.",
};
const PLACEHOLDER: Readonly<Record<keyof AgentProfile, string>> = {
  role: "e.g. Copywriter",
  description: "e.g. Writes and edits our blog posts and newsletters.",
  instructions: "e.g. Always reply in French. Never publish anything without asking me first.",
};

export function profileTooLong(p: ProfileDraft): (keyof AgentProfile) | undefined {
  return (Object.keys(PROFILE_LIMITS) as (keyof AgentProfile)[]).find((f) => profileLength(p[f]) > PROFILE_LIMITS[f]);
}

function Field({ field, value, onChange, error }: { field: keyof AgentProfile; value: string; onChange: (v: string) => void; error: boolean }) {
  const n = profileLength(value);
  const max = PROFILE_LIMITS[field];
  const over = n > max;
  const id = `profile-${field}`;
  return (
    <label className="profile-field">
      <span className="label-row">{LABEL[field]}
        {/* The count shows only near the limit: an empty form shouldn't look like a quota to fill. */}
        {n >= max * 0.8 ? <span className={`counter${over ? " over" : ""}`} data-testid={`${id}-count`} aria-live="polite">{n}/{max}</span> : null}</span>
      {field === "role"
        ? <input data-testid={id} value={value} placeholder={PLACEHOLDER[field]} onChange={(e) => onChange(e.target.value)} autoComplete="off" aria-invalid={over || error || undefined} />
        : <textarea data-testid={id} value={value} placeholder={PLACEHOLDER[field]} rows={field === "instructions" ? 4 : 2} onChange={(e) => onChange(e.target.value)} aria-invalid={over || error || undefined} />}
      <span className="hint">{HINT[field]}</span>
    </label>
  );
}

/** Role and description always shown; instructions inline or in a collapsed section. Text only, never markup. */
export function ProfileFields({ value, onChange, errorField, collapseInstructions = false }: {
  value: ProfileDraft; onChange: (p: ProfileDraft) => void; errorField?: keyof AgentProfile | undefined; collapseInstructions?: boolean;
}) {
  const set = (f: keyof AgentProfile) => (v: string) => onChange({ ...value, [f]: v });
  const instructions = <Field field="instructions" value={value.instructions} onChange={set("instructions")} error={errorField === "instructions"} />;
  return (
    <>
      <Field field="role" value={value.role} onChange={set("role")} error={errorField === "role"} />
      <Field field="description" value={value.description} onChange={set("description")} error={errorField === "description"} />
      {collapseInstructions
        ? <details className="instructions" data-testid="profile-instructions-section" open={value.instructions !== "" || errorField === "instructions"}><summary>Standing instructions <span className="req">(optional, rarely needed)</span></summary>{instructions}</details>
        : instructions}
    </>
  );
}
