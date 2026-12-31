// #1672 criterion 5 [automapal-orcie-fe-3]: a sign-in group as a policy principal, `group:<sourceId>:<group>`. The owner picks
// a sign-in source that reports groups (a plugin source), then types the group's name as that source names it. Shared by
// Roles & policies and the "Who can do what here" table, so both build and show a group the same way.
import { forwardRef } from "react";
import type { SigninSourceRow } from "./api";
import { parsePrincipal, type Principal } from "./contract";
import { useT } from "./i18n";

export interface GroupSource { readonly id: string; readonly label: string }
export interface GroupPick { readonly source: string; readonly group: string }

/** A source id a group principal can name (the contract takes 1-64 letters, digits, `_` or `-`). */
const PRINCIPAL_SOURCE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The sources a group can come from: plugin sources (google and password report no groups), in the server's order. */
export function groupSources(rows: readonly SigninSourceRow[] | undefined): readonly GroupSource[] {
  return (rows ?? []).filter((s) => s.kind === "plugin" && PRINCIPAL_SOURCE_ID.test(s.id)).map((s) => ({ id: s.id, label: s.label }));
}

/** `group:<source>:<group>`, or undefined when the server would refuse it (an empty name, a space, or too long). */
export function groupPrincipal(pick: GroupPick): Principal | undefined {
  const p = `group:${pick.source}:${pick.group.trim()}`;
  return parsePrincipal(p) ? (p as Principal) : undefined;
}

/** The source and group a `group:` principal names, or undefined for any other principal. */
export function groupOf(principal: string): GroupPick | undefined {
  const m = /^group:([^:]+):(.+)$/.exec(principal);
  return m ? { source: m[1]!, group: m[2]! } : undefined;
}

/** How a group reads: its name and where it comes from (the source's label when known, else its id). */
export function useGroupText(sources: readonly GroupSource[]): (g: GroupPick) => string {
  const tr = useT();
  return (g) => tr("access.group.row", { group: g.group, source: sources.find((s) => s.id === g.source)?.label ?? g.source });
}

/** The source select and the group name input. `invalid` marks the name refused, with the error line under it. */
export const GroupPicker = forwardRef<HTMLInputElement, {
  idBase: string; testid: string; sources: readonly GroupSource[]; value: GroupPick; invalid: boolean;
  onChange: (v: GroupPick) => void;
}>(function GroupPicker({ idBase, testid, sources, value, invalid, onChange }, ref) {
  const tr = useT();
  const source = sources.some((s) => s.id === value.source) ? value.source : sources[0]?.id ?? "";
  return (
    <>
      <div className="group-pick-field">
        <label htmlFor={`${idBase}-source`}>{tr("access.group.source")}</label>
        <select id={`${idBase}-source`} data-testid={`${testid}-source`} value={source} onChange={(e) => onChange({ ...value, source: e.target.value })}>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div className="group-pick-field">
        <label htmlFor={`${idBase}-group`}>{tr("access.group.name")}</label>
        <input id={`${idBase}-group`} ref={ref} data-testid={`${testid}-group`} value={value.group} autoCapitalize="off" autoComplete="off" spellCheck={false} maxLength={128}
          aria-invalid={invalid || undefined} aria-describedby={`${idBase}-group-hint${invalid ? ` ${idBase}-group-err` : ""}`}
          onChange={(e) => onChange({ source, group: e.target.value })} />
        <p className="admin-sub" id={`${idBase}-group-hint`}>{tr("access.group.name.hint")}</p>
        {invalid ? <p className="error" role="alert" id={`${idBase}-group-err`} data-testid={`${testid}-group-error`}>{tr("access.group.err.name")}</p> : null}
      </div>
    </>
  );
});
