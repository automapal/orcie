// D3667 §4 (Q195) [automapal-orcie-fe-4]: an invite picks owner or member, nothing more. Members can see and chat with all
// agents; owners can do everything. It keeps useGrants' state, so the body it sends is `{role:"member", canSend:true, rooms:[]}`
// or `{role:"owner", rooms:[]}` (a full owner: no rooms, no agents, no scope).
import type { GrantsState } from "./GrantsPicker";
import { useT } from "./i18n";

export type SpaceRole = "owner" | "member";

export const roleOfState = (s: GrantsState): SpaceRole => (s.choice === "owner" ? "owner" : "member");

export function RolePicker({ name, state, onChange: change, allowOwner = false, busy = false, errorId }: {
  name: string;
  state: GrantsState;
  onChange: (s: GrantsState) => void;
  /** Offer Owner (the server still lets only the first owner invite one). */
  allowOwner?: boolean;
  /** The invite is on its way: every choice stays focusable but aria-disabled, and changes are ignored. */
  busy?: boolean;
  /** The caller's failed-send message, while it shows. */
  errorId?: string | undefined;
}) {
  const tr = useT();
  const role = roleOfState(state);
  const pick = (r: SpaceRole) => { if (!busy) change({ choice: r, rooms: new Set(), agents: new Set(), scope: undefined }); };
  const off = busy || undefined;
  const desc = errorId || undefined;
  return (
    <fieldset className="role-picker" data-testid="role-picker">
      <legend>{tr("people.role.legend")}</legend>
      <label><input type="radio" name={`role-${name}`} data-testid="access-role-member" checked={role === "member"} aria-disabled={off} aria-describedby={desc} onChange={() => pick("member")} /> {tr("people.role.member")}</label>
      {allowOwner ? <label><input type="radio" name={`role-${name}`} data-testid="access-role-owner" checked={role === "owner"} aria-disabled={off} aria-describedby={desc} onChange={() => pick("owner")} /> {tr("people.role.owner")}</label> : null}
      <p className="req-meta" data-testid="role-picker-note">{tr("people.role.sentence")}</p>
    </fieldset>
  );
}
