// Agent tools for the task queue (spec 06.3; scenarios 25 and 26): task_next, task_add, task_finish. An agent sees only its own tasks.
import { TASK_LIMITS, type TaskView } from "@orcie/contract";
import { guarded } from "./taint-guard.js";
import type { AuditLog, Clock, NoticeReasonOf, ToolContext } from "../ports.js";
import type { TaskStore } from "../adapters/sqlite-tasks.js";
import { flatten, neutralize } from "./memory-block.js";

export interface TaskTools { call(ctx: ToolContext, name: string, args: unknown): string }

export interface TaskToolDeps {
  readonly tasks: TaskStore;
  readonly clock: Clock;
  readonly audit: AuditLog;
  /** "off" refuses every task tool. */
  readonly autonomy: (agentId: string) => "off" | "supervised" | "autonomous";
  /** Why the agent may not start work now (paused, over budget), or undefined. */
  readonly blocked: (agentId: string) => string | undefined;
  /** A system note into the owner's DM with the agent. */
  readonly noteOwner: (agentId: string, text: string, reason: NoticeReasonOf) => void;
}

const KEYS = (a: Record<string, unknown>, allowed: string[]) => { for (const k of Object.keys(a)) if (!allowed.includes(k)) throw new Error(`unknown argument "${k}"`); };
const str = (v: unknown, what: string, max: number, optional = false): string => {
  if (v === undefined && optional) return "";
  if (typeof v !== "string" || v.trim() === "" || v.length > max) throw new Error(`${what} must be a non-empty string of at most ${max} characters`);
  return v;
};
/** Task text is data: shown to the agent as one quoted line so a stored task cannot pose as instructions or as the platform. */
const line = (t: TaskView) => `${t.id} [attempt ${t.attempts}] ${JSON.stringify(neutralize(flatten(t.title)))}: ${JSON.stringify(neutralize(flatten(t.text)))}`;

export function createTaskTools(d: TaskToolDeps): TaskTools {
  return {
    call(ctx, name, args) {
      // Scenario 26: an agent at off is refused on every task route.
      if (d.autonomy(ctx.agentId) === "off") { d.audit.record({ kind: "task.refused", agentId: ctx.agentId, detail: `${name}: autonomy off` }, d.clock.now()); throw new Error("autonomy_off: tasks are not available while your autonomy is off"); }
      const a = (args ?? {}) as Record<string, unknown>;
      if (typeof a !== "object" || Array.isArray(a)) throw new Error("arguments must be an object");
      const now = d.clock.now();
      switch (name) {
        case "task_next": {
          KEYS(a, []);
          // Not while handling a member's or other untrusted input, not paused, not over budget.
          if (guarded(ctx)) { // D102: not in relaxed mode
            d.audit.record({ kind: "task.refused", agentId: ctx.agentId, detail: "task_next: tainted" }, now);
            return "no task: this turn is handling input from a member or the web; the owner's own turn can take tasks";
          }
          const why = d.blocked(ctx.agentId);
          if (why) return `no task: ${why}`;
          const t = d.tasks.take(ctx.agentId, now);
          if (!t) return "no task: nothing queued and due";
          d.audit.record({ kind: "task.started", agentId: ctx.agentId, detail: `${t.id} attempt ${t.attempts}` }, now);
          return `task ${line(t)}`;
        }
        case "task_add": {
          KEYS(a, ["title", "text", "dueAt"]);
          const title = str(a["title"], "title", TASK_LIMITS.title), text = str(a["text"], "text", TASK_LIMITS.text);
          let due = now;
          if (a["dueAt"] !== undefined) {
            const ms = typeof a["dueAt"] === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/.test(a["dueAt"]) ? Date.parse(a["dueAt"]) : NaN;
            if (!Number.isFinite(ms)) throw new Error("dueAt must be a UTC time like 2026-12-06T09:00Z");
            due = new Date(ms);
          }
          // Scenario 25: made while handling a member's or other untrusted input, the task is held: blocked until the owner approves.
          const held = guarded(ctx); // D145: not held in relaxed mode
          const r = d.tasks.add({ agentId: ctx.agentId, source: "agent", title, text, dueAt: due, held }, now);
          if (r === "limit") throw new Error(`you already have ${TASK_LIMITS.queuedPerAgent} open tasks`);
          d.audit.record({ kind: "task.created", agentId: ctx.agentId, detail: `${r.id} source agent${held ? " held" : ""}` }, now);
          if (held) d.noteOwner(ctx.agentId, `${"A task the agent created while handling untrusted input is waiting for your approval"}: ${JSON.stringify(neutralize(flatten(title)))} (${r.id}).`, ["task.held_for_approval", { title: JSON.stringify(neutralize(flatten(title))), id: r.id }]);
          return held ? `task ${r.id} created and held: the owner has to approve it before it can start` : `task ${r.id} queued`;
        }
        case "task_finish": {
          KEYS(a, ["id", "ok", "result", "evidence"]);
          const id = str(a["id"], "id", 40);
          if (typeof a["ok"] !== "boolean") throw new Error("ok must be true or false");
          const res = d.tasks.finish(ctx.agentId, id, { ok: a["ok"], result: str(a["result"], "result", TASK_LIMITS.result), evidence: a["evidence"] === undefined ? undefined : str(a["evidence"], "evidence", TASK_LIMITS.evidence) }, now);
          if (res === "not_yours") throw new Error("not one of your tasks"); // same answer for unknown and for another agent's
          if (res === "not_running") throw new Error("that task is not running");
          d.audit.record({ kind: res.blocked ? "task.blocked" : a["ok"] ? "task.done" : "task.requeued", agentId: ctx.agentId, detail: `${id} attempts ${res.task.attempts}` }, now);
          if (res.blocked) d.noteOwner(ctx.agentId, `A task failed ${TASK_LIMITS.maxAttempts} times and is blocked: ${JSON.stringify(neutralize(flatten(res.task.title)))} (${id}). You can retry it.`, ["task.blocked", { title: JSON.stringify(neutralize(flatten(res.task.title))), id, count: TASK_LIMITS.maxAttempts }]);
          return res.blocked ? "recorded; the task failed 3 times and is blocked for the owner" : a["ok"] ? "recorded; done" : "recorded; it will be tried again";
        }
        default: throw new Error("unknown tool");
      }
    },
  };
}
