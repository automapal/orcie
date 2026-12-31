// byo-agents §9.5 [automapal-orcie-fe-3]: the room policy in Room settings (owner or co-owner only; a member never gets this).
// Whose post starts work, where reports go, how many agent-only turns before the room holds, and the stall guard. Saved whole
// through PATCH /api/rooms/:id {policy}; `{}` clears it.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ROOM_POLICY_LIMITS, type RoomPolicy } from "./contract";
import { ApiError } from "./api";
import { roomErrorText } from "./RoomControls";
import { useT } from "./i18n";

export interface PolicyPerson { readonly id: string; readonly name: string; readonly owner: boolean }
export interface PolicyAgent { readonly id: string; readonly name: string }
export interface PolicyTarget { readonly id: string; readonly title: string; readonly kind: "dm" | "room" }

type AssignKind = "anyone" | "owners" | "list";
export interface PolicyDraft {
  readonly assign: AssignKind; readonly people: readonly string[]; readonly agents: readonly string[];
  readonly reportsTo: string; readonly noLimit: boolean; readonly maxRounds: string; readonly stallMinutes: string;
}

const { maxRounds: MR, stallMinutes: SM, assignIds: IDS } = ROOM_POLICY_LIMITS;
const whole = (s: string, lo: number, hi: number): number | undefined => {
  const t = s.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= lo && n <= hi ? n : undefined;
};

/** The form's starting values for a stored policy (absent = the defaults: anyone, no reports, no limit, 5 minutes). */
export function draftOf(p: RoomPolicy | undefined): PolicyDraft {
  const a = p?.assign;
  return {
    assign: a === undefined || a === "anyone" ? "anyone" : a === "owners" ? "owners" : "list",
    people: typeof a === "object" ? [...a.people] : [], agents: typeof a === "object" ? [...a.agents] : [],
    reportsTo: typeof p?.reportsTo === "string" ? p.reportsTo : "",
    noLimit: typeof p?.maxRounds !== "number", maxRounds: typeof p?.maxRounds === "number" ? String(p.maxRounds) : "",
    stallMinutes: String(p?.stallMinutes ?? SM.default),
  };
}

/** What is wrong with each field, by key; empty when the draft can be saved. */
export function draftProblems(d: PolicyDraft): { maxRounds?: true; stallMinutes?: true; tooMany?: true } {
  return {
    ...(!d.noLimit && whole(d.maxRounds, MR.min, MR.max) === undefined ? { maxRounds: true as const } : {}),
    ...(whole(d.stallMinutes, SM.min, SM.max) === undefined ? { stallMinutes: true as const } : {}),
    ...(d.assign === "list" && (d.people.length > IDS || d.agents.length > IDS) ? { tooMany: true as const } : {}),
  };
}

/** The closed policy to send: defaults are left out, so a room set back to the defaults saves `{}`. Call only without problems. */
export function policyOf(d: PolicyDraft): RoomPolicy {
  const rounds = d.noLimit ? undefined : whole(d.maxRounds, MR.min, MR.max);
  const stall = whole(d.stallMinutes, SM.min, SM.max);
  return {
    ...(d.assign === "owners" ? { assign: "owners" as const } : d.assign === "list" ? { assign: { people: [...d.people], agents: [...d.agents] } } : {}),
    ...(d.reportsTo ? { reportsTo: d.reportsTo } : {}),
    ...(rounds !== undefined ? { maxRounds: rounds } : {}),
    ...(stall !== undefined && stall !== SM.default ? { stallMinutes: stall } : {}),
  };
}

const same = (a: PolicyDraft, b: PolicyDraft) => JSON.stringify(policyOf(a)) === JSON.stringify(policyOf(b));

/**
 * The Policy part of the room menu. Collapsed behind one button so the menu stays short; the form keeps its own error (role=alert,
 * the description of Save) and says a save in the room menu's status line style (role=status, always in the page).
 */
export function RoomPolicySection({ policy, agents, targets, loadPeople, onSave }: {
  policy: RoomPolicy | undefined;
  /** The agents in this room (a listed agent outside the room has nothing to start). */
  agents: readonly PolicyAgent[];
  /** Where reports may go: the owner's agent DMs and the live rooms, this one left out. */
  targets: readonly PolicyTarget[];
  /** The people of this Orcie, loaded when the list is first shown. */
  loadPeople: () => Promise<readonly PolicyPerson[]>;
  onSave: (policy: RoomPolicy) => Promise<void>;
}) {
  const tr = useT();
  const uid = useId();
  const ids = { body: `${uid}-body`, assignHint: `${uid}-assign-hint`, rounds: `${uid}-rounds`, roundsHint: `${uid}-rounds-hint`,
    stall: `${uid}-stall`, stallHint: `${uid}-stall-hint`, reports: `${uid}-reports`, error: `${uid}-error`, people: `${uid}-people`, agents: `${uid}-agents` };
  const [open, setOpen] = useState(false);
  const saved = draftOf(policy);
  const [d, setD] = useState<PolicyDraft>(saved);
  const savedKey = JSON.stringify(policy ?? {});
  // A save elsewhere (or this one landing) resets the form to what the server holds.
  useEffect(() => setD(draftOf(policy)), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [people, setPeople] = useState<readonly PolicyPerson[] | undefined>(undefined);
  const [peopleFailed, setPeopleFailed] = useState(false);
  useEffect(() => {
    if (!open || d.assign !== "list" || people !== undefined || peopleFailed) return;
    let live = true;
    loadPeople().then((p) => { if (live) setPeople(p); }).catch(() => { if (live) setPeopleFailed(true); });
    return () => { live = false; };
  }, [open, d.assign, people, peopleFailed, loadPeople]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [said, setSaid] = useState("");
  const problems = draftProblems(d);
  const bad = Object.keys(problems).length > 0;
  const changed = !bad && !same(d, saved);
  const set = (p: Partial<PolicyDraft>) => { setD((x) => ({ ...x, ...p })); setSaid(""); };
  const toggle = (key: "people" | "agents", id: string, on: boolean) =>
    set({ [key]: on ? [...d[key].filter((x) => x !== id), id] : d[key].filter((x) => x !== id) });
  const ownerListed = people?.some((p) => p.owner && d.people.includes(p.id)) ?? true;
  const errorFor = (e: unknown) => e instanceof ApiError && e.code === "bad_reports_to" ? tr("room.policy.err.reportsTo")
    : e instanceof ApiError && e.status === 400 ? tr("room.policy.err.refused") : roomErrorText(e);

  function save(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current || bad || !changed) return;
    busyRef.current = true; setBusy(true); setError(undefined); setSaid("");
    onSave(policyOf(d)).then(() => setSaid(tr("room.policy.saved")), (err: unknown) => setError(errorFor(err)))
      .finally(() => { busyRef.current = false; setBusy(false); });
  }

  // Reports may point at a target that is gone from the list now (archived, left): it stays a choice so the form shows the truth.
  const known = d.reportsTo === "" || targets.some((x) => x.id === d.reportsTo);
  const errDesc = error ? ids.error : undefined;
  return (
    <div className="pop-label room-policy" data-testid="room-policy">
      <button type="button" className="pop-action" data-testid="room-policy-toggle" aria-expanded={open} aria-controls={ids.body}
        onClick={() => setOpen((o) => !o)}>{tr("room.policy.title")}</button>
      {open ? (
        <form id={ids.body} className="pop-form" onSubmit={save} data-testid="room-policy-form" aria-label={tr("room.policy.title")}>
          <fieldset className="pop-label">
            <legend>{tr("room.policy.assign")}</legend>
            {(["anyone", "owners", "list"] as const).map((k) => (
              <label key={k} className="pop-row">
                <input type="radio" name={`${uid}-assign`} data-testid={`room-policy-assign-${k}`} checked={d.assign === k}
                  aria-describedby={k === "list" ? ids.assignHint : undefined} onChange={() => set({ assign: k })} />
                <span>{tr(`room.policy.assign.${k}`)}</span>
              </label>
            ))}
            <p className="pop-hint" id={ids.assignHint} data-testid="room-policy-assign-hint">{tr("room.policy.assign.ownerToo")}</p>
            {d.assign === "list" ? (
              <>
                <fieldset className="pop-label" data-testid="room-policy-people">
                  <legend>{tr("room.policy.people")}</legend>
                  {people === undefined && !peopleFailed ? <p className="pop-hint" role="status">{tr("common.loading")}</p> : null}
                  {peopleFailed ? <p className="error" role="alert">{tr("room.policy.peopleFailed")}</p> : null}
                  {people?.map((p) => (
                    <label key={p.id} className="pop-row">
                      <input type="checkbox" data-testid="room-policy-person" data-id={p.id} checked={d.people.includes(p.id)} onChange={(e) => toggle("people", p.id, e.target.checked)} />
                      <span>{p.owner ? tr("room.policy.ownerName", { name: p.name }) : p.name}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset className="pop-label" data-testid="room-policy-agents">
                  <legend>{tr("room.policy.agents")}</legend>
                  {agents.length === 0 ? <p className="pop-hint">{tr("room.policy.noAgents")}</p> : null}
                  {agents.map((a) => (
                    <label key={a.id} className="pop-row">
                      <input type="checkbox" data-testid="room-policy-agent" data-id={a.id} checked={d.agents.includes(a.id)} onChange={(e) => toggle("agents", a.id, e.target.checked)} />
                      <span>{a.name}</span>
                    </label>
                  ))}
                </fieldset>
                {people !== undefined && !ownerListed ? <p className="pop-hint" data-testid="room-policy-no-owner"><span className="error">{tr("room.policy.noOwnerListed")}</span></p> : null}
                {problems.tooMany ? <p className="pop-hint"><span className="error">{tr("room.policy.tooMany", { max: IDS })}</span></p> : null}
              </>
            ) : null}
          </fieldset>
          <div className="pop-label">
            <label htmlFor={ids.reports}>{tr("room.policy.reportsTo")}</label>
            <select id={ids.reports} data-testid="room-policy-reports" value={d.reportsTo} aria-describedby={errDesc} onChange={(e) => set({ reportsTo: e.target.value })}>
              <option value="">{tr("room.policy.reportsNone")}</option>
              {targets.map((x) => <option key={x.id} value={x.id}>{tr(x.kind === "dm" ? "room.policy.reportsDm" : "room.policy.reportsRoom", { title: x.title })}</option>)}
              {!known ? <option value={d.reportsTo}>{tr("room.policy.reportsGone")}</option> : null}
            </select>
          </div>
          <div className="pop-label">
            <label htmlFor={ids.rounds}>{tr("room.policy.maxRounds")}</label>
            <span className="pop-inline">
              <input id={ids.rounds} type="number" inputMode="numeric" min={MR.min} max={MR.max} step={1} data-testid="room-policy-rounds" value={d.maxRounds}
                disabled={d.noLimit} aria-invalid={problems.maxRounds ? true : undefined} aria-describedby={ids.roundsHint}
                onChange={(e) => set({ maxRounds: e.target.value })} />
              <label className="pop-row">
                <input type="checkbox" data-testid="room-policy-no-limit" checked={d.noLimit}
                  onChange={(e) => set({ noLimit: e.target.checked })} />
                <span>{tr("room.policy.noLimit")}</span>
              </label>
            </span>
            <p className="pop-hint" id={ids.roundsHint} data-testid="room-policy-rounds-hint">{problems.maxRounds
              ? <span className="error">{tr("room.policy.roundsBad", { min: MR.min, max: MR.max })}</span>
              : tr("room.policy.roundsHint", { min: MR.min, max: MR.max })}</p>
          </div>
          <div className="pop-label">
            <label htmlFor={ids.stall}>{tr("room.policy.stall")}</label>
            <input id={ids.stall} type="number" inputMode="numeric" min={SM.min} max={SM.max} step={1} data-testid="room-policy-stall" value={d.stallMinutes}
              aria-invalid={problems.stallMinutes ? true : undefined} aria-describedby={ids.stallHint} onChange={(e) => set({ stallMinutes: e.target.value })} />
            <p className="pop-hint" id={ids.stallHint} data-testid="room-policy-stall-hint">{problems.stallMinutes
              ? <span className="error">{tr("room.policy.stallBad", { min: SM.min, max: SM.max })}</span>
              : tr("room.policy.stallHint", { min: SM.min, max: SM.max, def: SM.default })}</p>
          </div>
          <span className="pop-inline">
            <button type="submit" data-testid="room-policy-save" aria-disabled={busy || undefined} aria-describedby={errDesc} disabled={!changed}>{tr("room.policy.save")}</button>
          </span>
          {error ? <p className="error" role="alert" id={ids.error} data-testid="room-policy-error">{error}</p> : null}
          <p className="sr-only" role="status" data-testid="room-policy-status">{said}</p>
        </form>
      ) : null}
    </div>
  );
}
