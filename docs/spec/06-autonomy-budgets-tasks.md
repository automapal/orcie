# 06 Autonomy, budgets, pause and the task queue

## 1. Autonomy level (per agent)
- Values: **off** (default), **supervised**, **autonomous**. Unknown or corrupt values read as off. Stored separately so profile and resource edits can never change it; a re-created agent starts off; only the owner sees it.
- Only an owner session that passed 2FA can set it. Each real change is audited (from, to); a no-op is not.
- **off:** nothing in this document applies; the agent only reacts to messages.
- **supervised:** the agent may work its own task queue, commit, merge its own pull requests and deploy in its own repositories without per-action approval. Hard stops (the list in 05.4) always require owner approval.
- **autonomous:** supervised plus changing its own prompts and runbooks (see 1.1 below). Same hard stops; setting it needs an owner session with 2FA, like supervised.
- Platform-enforced where possible (secrets, resources, delete stay owner-only whatever the level); otherwise by the agent's instructions.

### 1.1 Autonomous: self-edit of prompts and runbooks (#576)
- **Own prompts:** at autonomous the agent may edit its own profile `instructions` and `skills` (tool `self_update`) and nothing else in its profile. Role, description, team, startingMemory, autonomy, budget, resources, tools, secrets and provider stay owner-only; the platform enforces this, not the prompt. `PROFILE_LIMITS` still apply.
- **Own runbooks:** each agent has named markdown runbooks (max 20, 8 KB each, names `[a-z0-9-]{1,40}`), listed by name in its system prompt. Tools `runbook_list`, `runbook_read`, `runbook_write`, `runbook_delete`. Below autonomous an agent can read its runbooks but not write them. The level is read when the tool is called.
- **Taint rule:** an edit made in a turn that handles member or other tainted input is not applied. It is stored as a held proposal the owner approves or rejects, as held tasks in 6.3. A member's message never rewrites an agent's prompt.
- **History and revert:** every applied edit creates a version `{v, at, by: agent|owner, field|runbook, from, to}` and is audited. The owner can view the history and revert to any version; a revert is a new version.
- **Rate limit:** at most 10 self-edits per agent per UTC day (applied and held count); more are refused with a reason and the reset time.
- **Same hard stops:** the 05.4 list still needs owner approval. A re-created agent starts at off, with no runbooks or history.
- Types, routes, refusal codes and audit kinds: `packages/contract/src/self-edit.ts`.

## 2. Pause and budget (every agent, D42)
- **Pause:** per agent and global. A paused agent starts no turn; messages stay unread; one system notice per conversation; delivered when it resumes (DMs at once, rooms on their next message). Per-agent pause and daily budgets apply to every agent, off included (D42): an agent at off still runs turns whenever an owner, member, room, agent or reminder wakes it, so it still needs an off switch and a cost ceiling. Autonomy only governs work the agent starts on its own (tasks). The global pause (Pause all) is the owner's emergency stop and covers every agent, off included (D41): it cancels every running and queued turn, wakes nothing while on, survives a restart, and on resume wakes each agent with unseen messages once and then fires due reminders. Pausing is one click from an owner session; resuming needs an owner session with CSRF and, when 2FA is enrolled, a 2FA-verified session.
- **Budget:** daily limits on tokens and actions (an action is one tool call). Defaults when unset: 5,000,000 tokens and 1,000 actions a day, never unlimited. The day is UTC.
- Tokens counted = priced tokens: input + output + 1.25 × cache writes + 0.1 × cache reads as reported by the agent runtime (#374); if the runtime does not report usage, the estimate (4 characters per token) is counted in input.
- At or over a limit no new turn starts (reason shown). Actions are also checked mid-turn: the turn is cancelled, its result dropped, and the message stays unread. Raising the budget, a new day or resume releases the agent.
- Known limits (document them in the UI): the token check happens only at turn start and can overshoot; the action cap is the reliable limit.
- Owner session with 2FA only. Audited: pause, resume, budget change (from/to), global pause/resume.
- Member-started turns are charged to the agent's own budget only; there is no per-person member budget (D88, owner 2026-12-08).

## 3. Task queue
- A task has: id, agent, source (schedule | ci | pr | reminder | user | agent), state (queued | running | done | failed | blocked), attempts, due time, title, text, result, evidence, held flag, cancelled flag.
- **Source is set by the server.** The owner creates user tasks; an agent creates agent tasks for itself only. A body naming source, state, agent or attempts is rejected.
- **Pull:** only for an agent above off, not paused, within budget, and not working on a member's message. It atomically takes the oldest queued, due, not-held task (running, attempts + 1). Otherwise returns nothing with the reason. An agent at off is refused on every task route.
- **Finish:** only the task's own agent, only while running, with result and evidence. A failure re-queues until 3 attempts, then the task is blocked, audited, and a system note goes to the owner.
- **Held tasks:** a task an agent creates while handling a member's message is created blocked and held; it cannot start until the owner approves; retry never clears a hold.
- **Cancel** is set only by the owner (an agent's result text never sets it); retry clears it.
- Owner routes (2FA session only): list, add, cancel, approve, retry. All task events audited.
- Task text is data; nothing in a task changes what the platform allows.
- Later items: a heartbeat and supervisor that restarts stuck supervised agents and requires a handoff note before a context rollover; outcome records (CI result, PR merged, QA verdict, owner thumbs) feeding a per-agent lessons file; scheduled and CI-triggered task sources.

## 4. Acceptance
- A paused agent receives no turn, and resuming delivers what it missed.
- A member's message cannot make an agent create a runnable task; it appears held.
- An agent at off gets refused on the task routes.
