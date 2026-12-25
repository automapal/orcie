import { PROFILE_LIMITS, type AgentProfile } from "./contract";
import { profileLength } from "./api";
import { useT } from "./i18n";
import { closeOnEscape } from "./detailsEscape";

export type ProfileDraft = { role: string; description: string; instructions: string; skills: string; startingMemory: string };
export const EMPTY_PROFILE: ProfileDraft = { role: "", description: "", instructions: "", skills: "", startingMemory: "" };
/** The draft of a stored profile (older profiles have no skills or starting memory). */
export const draftOf = (p: AgentProfile): ProfileDraft => ({ role: p.role, description: p.description, instructions: p.instructions, skills: p.skills ?? "", startingMemory: p.startingMemory ?? "" });

export function profileTooLong(p: ProfileDraft): (keyof AgentProfile) | undefined {
  return (Object.keys(PROFILE_LIMITS) as (keyof AgentProfile)[]).find((f) => profileLength(p[f]) > PROFILE_LIMITS[f]);
}

function Field({ field, value, onChange, error }: { field: keyof AgentProfile; value: string; onChange: (v: string) => void; error: boolean }) {
  const tr = useT();
  const n = profileLength(value);
  const max = PROFILE_LIMITS[field];
  const over = n > max;
  const id = field === "startingMemory" ? "profile-memory" : `profile-${field}`; // test ids stay lowercase
  return (
    <label className="profile-field">
      <span className="label-row">{tr(`profile.field.${field}.label`)}
        {/* The count shows only near the limit: an empty form shouldn't look like a quota to fill. */}
        {n >= max * 0.8 ? <span className={`counter${over ? " over" : ""}`} data-testid={`${id}-count`} aria-live="polite">{n}/{max}</span> : null}</span>
      {field === "role" || field === "skills"
        ? <input data-testid={id} value={value} placeholder={tr(`profile.field.${field}.ph`)} onChange={(e) => onChange(e.target.value)} autoComplete="off" aria-invalid={over || error || undefined} />
        : <textarea data-testid={id} value={value} placeholder={tr(`profile.field.${field}.ph`)} rows={field === "instructions" || field === "startingMemory" ? 4 : 2} onChange={(e) => onChange(e.target.value)} aria-invalid={over || error || undefined} />}
      <span className="hint">{tr(`profile.field.${field}.hint`)}</span>
    </label>
  );
}

/** Role and description always shown; instructions inline or in a collapsed section. Text only, never markup. */
export function ProfileFields({ value, onChange, errorField, collapseInstructions = false }: {
  value: ProfileDraft; onChange: (p: ProfileDraft) => void; errorField?: keyof AgentProfile | undefined; collapseInstructions?: boolean;
}) {
  const tr = useT();
  const set = (f: keyof AgentProfile) => (v: string) => onChange({ ...value, [f]: v });
  const instructions = <Field field="instructions" value={value.instructions} onChange={set("instructions")} error={errorField === "instructions"} />;
  const memory = <Field field="startingMemory" value={value.startingMemory} onChange={set("startingMemory")} error={errorField === "startingMemory"} />;
  return (
    <>
      <Field field="role" value={value.role} onChange={set("role")} error={errorField === "role"} />
      <Field field="description" value={value.description} onChange={set("description")} error={errorField === "description"} />
      <Field field="skills" value={value.skills} onChange={set("skills")} error={errorField === "skills"} />
      {collapseInstructions
        ? <details className="instructions" data-testid="profile-memory-section" onKeyDown={closeOnEscape} open={value.startingMemory !== "" || errorField === "startingMemory"}><summary>{tr("profile.field.startingMemory.label")} <span className="req">{tr("profile.optional")}</span></summary>{memory}</details>
        : memory}
      {collapseInstructions
        ? <details className="instructions" data-testid="profile-instructions-section" onKeyDown={closeOnEscape} open={value.instructions !== "" || errorField === "instructions"}><summary>{tr("profile.field.instructions.label")} <span className="req">{tr("profile.optionalRare")}</span></summary>{instructions}</details>
        : instructions}
    </>
  );
}
