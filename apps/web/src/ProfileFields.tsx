import { PROFILE_LIMITS, type AgentProfile } from "./contract";
import { profileLength } from "./api";
import { useEffect, useRef } from "react";
import { useT } from "./i18n";
import { closeOnEscape } from "./detailsEscape";

export type ProfileDraft = { role: string; description: string; instructions: string; skills: string; startingMemory: string };
export const EMPTY_PROFILE: ProfileDraft = { role: "", description: "", instructions: "", skills: "", startingMemory: "" };
/** The draft of a stored profile (older profiles have no skills or starting memory). */
export const draftOf = (p: AgentProfile): ProfileDraft => ({ role: p.role, description: p.description, instructions: p.instructions, skills: p.skills ?? "", startingMemory: p.startingMemory ?? "" });

export function profileTooLong(p: ProfileDraft): (keyof AgentProfile) | undefined {
  return (Object.keys(PROFILE_LIMITS) as (keyof AgentProfile)[]).find((f) => profileLength(p[f]) > PROFILE_LIMITS[f]);
}

// #406 [automapal-orcie-fe-4]: the field is named by its label text alone (the wrapping <label> used to fold its hint and
// count into the name) and described by its hint, by the count once over the limit, and by the form's error (`errorId`)
// once the server refuses this field.
function Field({ field, value, onChange, error, errorId }: { field: keyof AgentProfile; value: string; onChange: (v: string) => void; error: boolean; errorId?: string | undefined }) {
  const tr = useT();
  const n = profileLength(value);
  const max = PROFILE_LIMITS[field];
  const over = n > max;
  const id = field === "startingMemory" ? "profile-memory" : `profile-${field}`; // test ids stay lowercase
  const describedBy = [`${id}-hint`, over ? `${id}-count` : "", error && errorId ? errorId : ""].filter(Boolean).join(" ");
  const aria = { "aria-labelledby": `${id}-label`, "aria-describedby": describedBy, "aria-invalid": over || error || undefined } as const;
  return (
    <label className="profile-field">
      <span className="label-row"><span id={`${id}-label`}>{tr(`profile.field.${field}.label`)}</span>
        {/* The count shows only near the limit: an empty form shouldn't look like a quota to fill. #235 [automapal-orcie-fe]: the
            live region is always mounted (one inserted with its text already in it is often not read), and the count fills it. */}
        <span className="counter-live" aria-live="polite" data-testid={`${id}-count-live`}>{n >= max * 0.8 ? <>
          {/* #463 [automapal-orcie-fe-4]: "61/60" read out as numbers says neither "characters" nor "too long", so the visible
              count is hidden from screen readers and words say it, also as the field's description once over the limit. */}
          <span className={`counter${over ? " over" : ""}`} data-testid={`${id}-count`} aria-hidden="true">{n}/{max}</span>
          <span className="sr-only" id={`${id}-count`} data-testid={`${id}-count-text`}>{over ? tr("profile.countOver", { n, max, extra: n - max }) : tr("profile.count", { n, max })}</span>
        </> : null}</span></span>
      {field === "role" || field === "skills"
        ? <input data-testid={id} value={value} placeholder={tr(`profile.field.${field}.ph`)} onChange={(e) => onChange(e.target.value)} autoComplete="off" {...aria} />
        : <textarea data-testid={id} value={value} placeholder={tr(`profile.field.${field}.ph`)} rows={field === "instructions" || field === "startingMemory" ? 4 : 2} onChange={(e) => onChange(e.target.value)} {...aria} />}
      <span className="hint" id={`${id}-hint`}>{tr(`profile.field.${field}.hint`)}</span>
    </label>
  );
}

/** Role and description always shown; instructions inline or in a collapsed section. Text only, never markup. */
export function ProfileFields({ value, onChange, errorField, errorId, collapseInstructions = false }: {
  value: ProfileDraft; onChange: (p: ProfileDraft) => void; errorField?: keyof AgentProfile | undefined;
  /** #406: the id of the form's error text, so the refused field (`errorField`) is described by it. */
  errorId?: string | undefined; collapseInstructions?: boolean;
}) {
  const tr = useT();
  const set = (f: keyof AgentProfile) => (v: string) => onChange({ ...value, [f]: v });
  // #235 [automapal-orcie-fe]: `open` only reaches the DOM when it changes, so a section someone closed by hand stayed shut
  // when the server then refused its field: the error pointed at a field nobody could see or focus. It opens again here.
  const memorySection = useRef<HTMLDetailsElement>(null);
  const instructionsSection = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const section = errorField === "startingMemory" ? memorySection.current : errorField === "instructions" ? instructionsSection.current : null;
    if (section && !section.open) section.open = true;
  }, [errorField, errorId]);
  const instructions = <Field field="instructions" value={value.instructions} onChange={set("instructions")} error={errorField === "instructions"} errorId={errorId} />;
  const memory = <Field field="startingMemory" value={value.startingMemory} onChange={set("startingMemory")} error={errorField === "startingMemory"} errorId={errorId} />;
  return (
    <>
      <Field field="role" value={value.role} onChange={set("role")} error={errorField === "role"} errorId={errorId} />
      <Field field="description" value={value.description} onChange={set("description")} error={errorField === "description"} errorId={errorId} />
      <Field field="skills" value={value.skills} onChange={set("skills")} error={errorField === "skills"} errorId={errorId} />
      {collapseInstructions
        ? <details className="instructions" data-testid="profile-memory-section" ref={memorySection} onKeyDown={closeOnEscape} open={value.startingMemory !== "" || errorField === "startingMemory"}><summary>{tr("profile.field.startingMemory.label")} <span className="req">{tr("profile.optional")}</span></summary>{memory}</details>
        : memory}
      {collapseInstructions
        ? <details className="instructions" data-testid="profile-instructions-section" ref={instructionsSection} onKeyDown={closeOnEscape} open={value.instructions !== "" || errorField === "instructions"}><summary>{tr("profile.field.instructions.label")} <span className="req">{tr("profile.optionalRare")}</span></summary>{instructions}</details>
        : instructions}
    </>
  );
}
