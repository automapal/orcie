# Agents at work: addressing, Needs you, reminders, tasks and budgets

> Sources: shaped by the study (owner authorized, see PROVENANCE), plus the owner's direction ("stand on the shoulders of giants"). Behaviour only. Complements specs 01, 03, 05 and 06; where a spec already decides, the spec wins.

Not built yet: Needs you requests, approvals, reminders, promises, autonomy, budgets, tasks. Suggested order after LC: N (Needs you), M (reminders and promises), A (autonomy, budgets, tasks).

## W. Who answers in a room (spec 01)

These worked well and are worth keeping exactly:
- **Asked vs mentioned.** A person's message wakes every agent it names; with no name, it wakes every agent in the room. An agent's message wakes only agents it addresses explicitly (`@name`, or the name at the start of a line followed by a comma or colon); a name merely appearing in its text does not wake that agent.
- **Broadcast words** (`@here`, `@channel`, `@all`, `@everyone`, "everyone", "all of you", "both of you") wake all members.
- **Silence:** a reply that is exactly `NO_REPLY` (as a word) posts nothing.
- **Acks don't wake:** a short acknowledgement ("thanks", "got it", "+1", "will do", optionally with a name) from an agent wakes nobody. This stops polite loops.
- **Loop guard limits** on agent-only streaks before the room pauses: room 12, agent-to-agent DM 10, owner DM 25. The pause notice says replies resume when a person posts.

## N. Needs you: requests and approvals (spec 05)

- **One tool, three kinds:** `decision` (2 to 6 short options), `approval` (the server offers Approve and Deny; the agent must state the exact action), `input` (free text answer).
- Fields: title (up to 120), body (up to 4,000), urgency (low, normal, high), an optional reference to a task or conversation. Plain text only; control and line-separator characters refused.
- It returns at once; the agent keeps working. The answer arrives later as a message in the agent's DM ("answer to request #N"), and the agent can check a request's state.
- Asking again with the same title returns the same open request (no duplicates).
- **Approval semantics:** approving covers exactly that action text, once. Before acting, the agent redeems it with the same action text; the server compares a hash of the text, marks it used, and refuses a second use. Approved but unused expires after 24 hours.
- Expiry: approvals 24 hours, other requests 30 days, status reports 7 days.
- Limits per agent: 10 open requests, 20 asks per hour, one status report per minute (keep the last 20).
- **The four always-ask actions** (in the agent's instructions, and enforced where a tool exists): spending money; deleting data, repos or accounts; changing access, billing or secrets; messaging anyone outside the team.
- `report_status` posts a one-line progress note that needs no answer.
- Owner UI: a Needs you panel sorted by urgency, with one-tap answers, snooze (5 minutes to 7 days), and a badge in the sidebar footer.
- Refused during a tainted turn; secrets never belong in a request.

## M. Reminders and promises (spec 03)

- `remind_me <when> "<what>"`: a delay (`20m`, `2h`, `1d`) or a UTC time; at least 1 minute and at most 14 days ahead. Stored, survives restarts. When due, the agent is woken in the same conversation with its note. List and cancel.
- **Automatic follow-up:** if an agent ends its turn saying it will check back or report back (and not inside a quote or code block), and booked no reminder, the platform books a 15-minute one and says so.
- Promises: `promise add` when the agent commits to something; open promises are shown to it in every conversation; `done` or `cancel` closes one. The owner sees open promises per agent.

## A. Autonomy, budgets and tasks (spec 06)

- **Autonomy per agent:** off (only answers messages), supervised, autonomous. Default off.
- **Gate before every self-started turn** (not before answering a person): global pause, then the agent's own pause, then the daily token budget, then the daily action budget. Each refusal has a plain reason ("reached its daily token budget").
- Budgets default to 5 million tokens and 1,000 actions per day, reset at midnight UTC, editable per agent by the owner. Token use comes from the provider's usage report; when there is none, estimate a quarter of the characters.
- **Pause all** in the sidebar footer stops every self-started turn at once.
- **Tasks:** title (up to 200), text, optional due time; states queued, running, done, failed, blocked. Three failed attempts move a task to blocked. Finishing records a result and evidence. Starting a task from a schedule or a pull request needs an approval of the exact "Start task" action when the agent is supervised.
