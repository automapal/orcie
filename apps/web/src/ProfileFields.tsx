import { PROFILE_LIMITS, type AgentProfile } from "./contract";
import { profileLength } from "./api";

export type ProfileDraft = { role: string; description: string; instructions: string };
export const EMPTY_PROFILE: ProfileDraft = { role: "", description: "", instructions: "" };

const LABEL: Readonly<Record<keyof AgentProfile, string>> = { role: "Role", description: "Description", instructions: "Instructions" };
const HINT: Readonly<Record<keyof AgentProfile, string>> = {
  role: "What the agent does, e.g. Copywriter.",
  description: "One or two sentences others will see.",
  instructions: "How the agent should work. Plain text; it never gives the agent extra tools or permissions.",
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
      <span className="label-row">{LABEL[field]} <span className={`counter${over ? " over" : ""}`} data-testid={`${id}-count`} aria-live="polite">{n}/{max}</span></span>
      {field === "role"
        ? <input data-testid={id} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" aria-invalid={over || error || undefined} />
        : <textarea data-testid={id} value={value} rows={field === "instructions" ? 6 : 2} onChange={(e) => onChange(e.target.value)} aria-invalid={over || error || undefined} />}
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
        ? <details className="instructions" data-testid="profile-instructions-section" open={value.instructions !== "" || errorField === "instructions"}><summary>Instructions (optional)</summary>{instructions}</details>
        : instructions}
    </>
  );
}
