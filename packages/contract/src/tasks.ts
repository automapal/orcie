// The task queue (spec 06.3, scenarios 25 and 26). Owner routes and the agent tools task_next, task_add and task_finish.

export type TaskSource = "schedule" | "ci" | "pr" | "reminder" | "user" | "agent";
export type TaskState = "queued" | "running" | "done" | "failed" | "blocked";

export const TASK_LIMITS = { title: 120, text: 4000, result: 4000, evidence: 2000, maxAttempts: 3, queuedPerAgent: 50 } as const;

/** A task as the owner sees it. The server sets source, state, attempts and agent; text is data and changes nothing the platform allows. */
export interface TaskView {
  readonly id: string;
  readonly agentId: string;
  readonly source: TaskSource;
  readonly state: TaskState;
  readonly attempts: number;
  readonly dueAt: string;
  readonly title: string;
  readonly text: string;
  readonly result?: string;
  readonly evidence?: string;
  /** Created while the agent handled a member's (or other untrusted) input: blocked until the owner approves; retry never clears it. */
  readonly held: boolean;
  readonly cancelled: boolean;
  /** byo-agents §9.4: the person who created it (POST /api/tasks), absent for an agent's own or an older task. */
  readonly createdBy?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// Owner routes (owner session that passed 2FA; a member gets the same 404 as an unknown route; every change is audited as task.*):
//   GET  /api/tasks?agentId=&state=       -> { tasks: TaskView[] } newest first, at most 200
//   POST /api/tasks   {agentId, title, text, dueAt?}  -> 201 TaskView, source "user". A body naming source, state, attempts or held is 400.
//   POST /api/tasks/:id/cancel            -> TaskView (cancelled, blocked). Only the owner sets it.
//   POST /api/tasks/:id/approve           -> TaskView. Clears the hold; a held task starts only after this.
//   POST /api/tasks/:id/retry             -> TaskView. Clears cancel and blocked and queues again; never clears a hold.
// Agent tools (the agent's own tasks only; refused at autonomy off with code autonomy_off):
//   task_next {}                          -> the oldest queued, due, not-held task, now running (attempts + 1), or "no task: <reason>".
//                                            Refused for a paused agent, one over budget, or in a turn handling a member's or untrusted input.
//   task_add {title, text, dueAt?}        -> source "agent", for itself only. Created blocked and held when the turn is tainted.
//   task_finish {id, ok, result, evidence?} -> only the task's own agent, only while running. ok false re-queues until 3 attempts, then
//                                            the task is blocked, audited as task.blocked, and the owner gets a system note.
