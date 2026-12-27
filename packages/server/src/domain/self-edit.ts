// Autonomous mode (spec 06.1.1, #576): the agent's own tools for its instructions, skills and runbooks, and the owner's side of them
// (history, revert, runbooks, held proposals). The autonomy level is read at call time. [automapal-orcie-be-4]
import { RUNBOOK_LIMITS, SELF_EDIT_FIELD_MAX, SELF_EDIT_LIMITS, isRunbookName, isSelfEditField, mayWriteSelf, runbookBytes,
  type AutonomyLevel, type HeldProposal, type HeldProposalState, type ProfileVersion, type Runbook, type RunbookSummary, type SelfEditField, type SelfEditRefusal } from "@orcie/contract";
import { guarded } from "./taint-guard.js";
import type { AuditLog, Clock, ToolContext } from "../ports.js";
import type { SelfEditStore, Target } from "../adapters/sqlite-self-edit.js";

export interface SelfEditDeps {
  readonly store: SelfEditStore;
  readonly clock: Clock;
  readonly audit: AuditLog;
  readonly autonomy: (agentId: string) => AutonomyLevel;
  /** The agent's current text for a field, or undefined when there is no such agent. */
  readonly getField: (agentId: string, field: SelfEditField) => string | undefined;
  /** Writes the field; `by` says who (the caller keeps the member-writer marker for an agent edit). */
  readonly setField: (agentId: string, field: SelfEditField, value: string, by: "agent" | "owner") => void;
  /** Owner-only stream event for a new or decided proposal. */
  readonly publish: (agentId: string, proposal: HeldProposal) => void;
}

export type Res<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly status: number; readonly code: SelfEditRefusal };
const ok = <T>(value: T): Res<T> => ({ ok: true, value });
const no = (status: number, code: SelfEditRefusal): Res<never> => ({ ok: false, status, code });

export interface SelfEdit {
  call(ctx: ToolContext, name: string, args: unknown): string;
  names(agentId: string): string[];
  history(agentId: string): ProfileVersion[];
  revert(agentId: string, v: unknown): Res<ProfileVersion>;
  runbooks(agentId: string): RunbookSummary[];
  runbook(agentId: string, name: string): Runbook | undefined;
  putRunbook(agentId: string, name: string, text: unknown): Res<Runbook>;
  deleteRunbook(agentId: string, name: string): Res<true>;
  proposals(agentId: string, state: HeldProposalState): HeldProposal[];
  approve(agentId: string, id: string): Res<{ proposal: HeldProposal; version: ProfileVersion }>;
  /** `note` is added to the audit detail, e.g. " (manager <id>)" when a D125 manager rejects. */
  reject(agentId: string, id: string, note?: string): Res<HeldProposal>;
}

const KEYS = (a: Record<string, unknown>, allowed: string[]) => { for (const k of Object.keys(a)) if (!allowed.includes(k)) throw new Error(`unknown argument "${k}"`); };
const refuse = (code: SelfEditRefusal, why: string): never => { throw new Error(`${code}: ${why}`); };
const label = (t: Target) => ("field" in t ? t.field : `runbook ${t.runbook}`);

export function createSelfEdit(d: SelfEditDeps): SelfEdit {
  const { store } = d;
  const current = (agentId: string, t: Target): string | null => ("field" in t ? d.getField(agentId, t.field) ?? null : store.runbook(agentId, t.runbook)?.text ?? null);
  const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  /** Writes the text and records a version. `to` null deletes a runbook. */
  const apply = (agentId: string, t: Target, to: string | null, by: "agent" | "owner", now: Date, revertOf?: number): ProfileVersion => {
    const from = current(agentId, t);
    if ("field" in t) d.setField(agentId, t.field, to ?? "", by);
    else store.setRunbook(agentId, t.runbook, to, now);
    return store.addVersion(agentId, { at: now, by, target: t, from, to, ...(revertOf !== undefined ? { revertOf } : {}) });
  };
  /** Size and count rules for a runbook write; the code, or undefined when fine. */
  const runbookProblem = (agentId: string, name: string, text: string): { status: number; code: SelfEditRefusal } | undefined => {
    if (!isRunbookName(name)) return { status: 400, code: "bad_runbook" };
    if (runbookBytes(text) > RUNBOOK_LIMITS.bytes) return { status: 413, code: "runbook_too_big" };
    if (!store.runbook(agentId, name) && store.runbooks(agentId).length >= RUNBOOK_LIMITS.perAgent) return { status: 409, code: "runbook_limit" };
    return undefined;
  };

  const agentEdit = (ctx: ToolContext, t: Target, to: string | null): string => {
    const now = d.clock.now();
    if (!mayWriteSelf(d.autonomy(ctx.agentId))) { d.audit.record({ kind: "agent.self_edit_refused", agentId: ctx.agentId, detail: `${label(t)}: autonomy_required` }, now); refuse("autonomy_required", "your autonomy is not autonomous, so you cannot change your own instructions, skills or runbooks"); }
    const start = dayStart(now);
    if (store.editsSince(ctx.agentId, start.toISOString()) >= SELF_EDIT_LIMITS.selfEditsPerDay) {
      refuse("daily_cap", `at most ${SELF_EDIT_LIMITS.selfEditsPerDay} self-edits per UTC day; the cap resets at ${new Date(start.getTime() + 86400000).toISOString()}`);
    }
    const from = current(ctx.agentId, t);
    if (guarded(ctx)) { // D145: not held in relaxed mode
      const p = store.addProposal({ agentId: ctx.agentId, at: now, reason: ctx.memberDm ? "member_input" : "tainted", target: t, from, to });
      store.noteEdit(ctx.agentId, now);
      d.audit.record({ kind: "agent.self_edit_held", agentId: ctx.agentId, detail: `${label(t)} ${p.id}` }, now);
      d.publish(ctx.agentId, p);
      return `held: ${p.id}. This turn handles input from a member or the web, so the change is stored for the owner to approve and is not applied yet`;
    }
    const v = apply(ctx.agentId, t, to, "agent", now);
    store.noteEdit(ctx.agentId, now);
    d.audit.record({ kind: "agent.self_edit", agentId: ctx.agentId, detail: `${label(t)} v${v.v}` }, now);
    return `applied: ${label(t)} is now version ${v.v}`;
  };

  return {
    call(ctx, name, args) {
      const a = (args ?? {}) as Record<string, unknown>;
      if (typeof a !== "object" || Array.isArray(a)) throw new Error("arguments must be an object");
      switch (name) {
        case "self_update": {
          KEYS(a, ["field", "value"]);
          if (!isSelfEditField(a["field"])) { d.audit.record({ kind: "agent.self_edit_refused", agentId: ctx.agentId, detail: "field_not_allowed" }, d.clock.now()); return refuse("field_not_allowed", "only instructions and skills can be changed by you"); }
          if (typeof a["value"] !== "string") throw new Error("value must be a string");
          if (a["value"].length > SELF_EDIT_FIELD_MAX[a["field"]]) return refuse("too_long", `${a["field"]} is at most ${SELF_EDIT_FIELD_MAX[a["field"]]} characters`);
          return agentEdit(ctx, { field: a["field"] }, a["value"]);
        }
        case "runbook_list": {
          KEYS(a, []);
          const l = store.runbooks(ctx.agentId);
          return l.length ? l.map((r) => `${r.name} (${r.bytes} bytes)`).join("\n") : "no runbooks";
        }
        case "runbook_read": {
          KEYS(a, ["name"]);
          if (!isRunbookName(a["name"])) return refuse("bad_runbook", "a runbook name is 1 to 40 characters of a-z, 0-9 and -");
          const r = store.runbook(ctx.agentId, a["name"]);
          if (!r) return refuse("runbook_missing", "no such runbook");
          return r.text;
        }
        case "runbook_write": {
          KEYS(a, ["name", "text"]);
          if (!isRunbookName(a["name"])) return refuse("bad_runbook", "a runbook name is 1 to 40 characters of a-z, 0-9 and -");
          if (typeof a["text"] !== "string") throw new Error("text must be a string");
          // The level is checked first: below autonomous nothing else about the write is revealed.
          if (!mayWriteSelf(d.autonomy(ctx.agentId))) return agentEdit(ctx, { runbook: a["name"] }, a["text"]);
          const p = runbookProblem(ctx.agentId, a["name"], a["text"]);
          if (p) return refuse(p.code, p.code === "runbook_too_big" ? `a runbook is at most ${RUNBOOK_LIMITS.bytes} bytes` : `at most ${RUNBOOK_LIMITS.perAgent} runbooks`);
          return agentEdit(ctx, { runbook: a["name"] }, a["text"]);
        }
        case "runbook_delete": {
          KEYS(a, ["name"]);
          if (!isRunbookName(a["name"])) return refuse("bad_runbook", "a runbook name is 1 to 40 characters of a-z, 0-9 and -");
          if (mayWriteSelf(d.autonomy(ctx.agentId)) && !store.runbook(ctx.agentId, a["name"])) return refuse("runbook_missing", "no such runbook");
          return agentEdit(ctx, { runbook: a["name"] }, null);
        }
        default: throw new Error("unknown tool");
      }
    },
    names: (agentId) => store.runbooks(agentId).map((r) => r.name),
    history: (agentId) => store.versions(agentId),
    revert(agentId, v) {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return no(400, "bad_revert");
      const ver = store.version(agentId, v);
      if (!ver) return no(404, "bad_version");
      const t: Target = ver.field ? { field: ver.field } : { runbook: ver.runbook! };
      const now = d.clock.now(), r = apply(agentId, t, ver.from, "owner", now, v);
      d.audit.record({ kind: "agent.profile_revert", agentId, detail: `${label(t)} to before v${v}, now v${r.v}` }, now);
      return ok(r);
    },
    runbooks: (agentId) => store.runbooks(agentId),
    runbook: (agentId, name) => store.runbook(agentId, name),
    putRunbook(agentId, name, text) {
      if (typeof text !== "string" || !isRunbookName(name)) return no(400, "bad_runbook");
      const p = runbookProblem(agentId, name, text);
      if (p) return no(p.status, p.code);
      const now = d.clock.now(), v = apply(agentId, { runbook: name }, text, "owner", now);
      d.audit.record({ kind: "agent.runbook_write", agentId, detail: `${name} v${v.v}` }, now);
      return ok(store.runbook(agentId, name)!);
    },
    deleteRunbook(agentId, name) {
      if (!isRunbookName(name)) return no(400, "bad_runbook");
      if (!store.runbook(agentId, name)) return no(404, "runbook_missing");
      const now = d.clock.now(), v = apply(agentId, { runbook: name }, null, "owner", now);
      d.audit.record({ kind: "agent.runbook_delete", agentId, detail: `${name} v${v.v}` }, now);
      return ok(true);
    },
    proposals: (agentId, state) => store.proposals(agentId, state),
    approve(agentId, id) {
      const p = store.proposal(agentId, id);
      if (!p) return no(404, "proposal_missing");
      if (p.state !== "held") return no(409, "proposal_decided");
      const t: Target = p.field ? { field: p.field } : { runbook: p.runbook! };
      if (current(agentId, t) !== p.from) return no(409, "proposal_stale");
      if (p.to !== null && "runbook" in t) { const bad = runbookProblem(agentId, t.runbook, p.to); if (bad) return no(bad.status, bad.code); }
      const now = d.clock.now(), version = apply(agentId, t, p.to, "owner", now);
      const done = store.decide(agentId, id, "approved", now)!;
      d.audit.record({ kind: "agent.proposal_approve", agentId, detail: `${p.id} ${label(t)} v${version.v}` }, now);
      d.publish(agentId, done);
      return ok({ proposal: done, version });
    },
    reject(agentId, id, note = "") {
      const p = store.proposal(agentId, id);
      if (!p) return no(404, "proposal_missing");
      const now = d.clock.now(), done = store.decide(agentId, id, "rejected", now);
      if (!done) return no(409, "proposal_decided");
      d.audit.record({ kind: "agent.proposal_reject", agentId, detail: `${p.id} ${label(p.field ? { field: p.field } : { runbook: p.runbook! })}${note}` }, now);
      d.publish(agentId, done);
      return ok(done);
    },
  };
}
