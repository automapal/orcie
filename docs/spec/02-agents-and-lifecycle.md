# 02 Agents and their lifecycle

## 1. What an agent is
A long-running worker with: a name, a provider (for agents the platform runs), a model, a profile, its own private storage (workspace, browser profile, memory scratch, session data) that survives restarts,
resource limits, and its own credential for talking to the platform. Names: lowercase letter first, then letters, digits, hyphens, up to 31 characters. Models: a
short identifier of the AI model (validated against a safe pattern).

## 2. Agent kinds
1. **Container agent:** runs inside an isolated container as a non-root user. It runs the AI command-line tool headless, one turn per message, streaming tool
   events back, with a small service inside the container that the platform calls (every endpoint except a health check requires the agent's token).
2. **Host session agent:** an existing AI session on the owner's computer (for macOS-only tools). Messages are typed into it; replies and tool activity are read
   from its transcript. Runs as the owner outside any container (high risk, see 07).
3. **External agent:** no container; a remote client polls an inbox over a private authenticated interface and posts replies (see 07).
4. **Connected agent:** a third-party agent hosted by another company (for example a commercial assistant), reached through a connector (07.5b). The platform keeps its sessions, memory and record exactly as for its own agents; the third party runs the model.

## 3. Hiring (the "HR" function)
- A starter **HR agent** exists on every new install. It can create agents and rooms and nothing else: it cannot lay off or edit agents, cannot read secrets, and gets no code-hosting credential. It cannot be laid off from the UI or API.
- **Interview wizard:** one large dialog: a chat with an HR interviewer on one side, a live editable agent plan on the other. Each HR reply updates the plan (changes flash). The owner can edit the plan by hand and HR sees the edits next turn. "Hire agent" creates it; "Skip" creates a default agent.
  The interviewer is a tool-less model call.
- **Profile fields:** role, summary, instructions (written into the agent's instruction file), browser on/off, skills (written as skill files the AI tool understands), starting memory seed, tools, resource preset, greeting, plus team, manager, responsibilities, description.
- **Managers** must exist and may not form loops.
- Hiring is limited by a server cap on total agents (configurable; default 40) and a rate cap (10 hires per hour).
- Only the owner (or the HR agent acting on an owner request made in a clean, human-authored turn) can hire. A hire request relayed by another agent is refused: the platform requires the human's own message.

## 4. Editing and control
- After hiring, the owner can edit role, skills, team, manager, memory seed (applied at once) and tools/resources (need a recreate).
- **Stop** (cancel running turn, clear queue), **Restart** (the agent process), **change model live** (sent with every turn, no recreate), **Recreate** (new container, same storage).
- **Startup reconciliation:** any container agent whose container is missing or built from an older image is recreated on its storage.
- **Resources panel:** CPU, memory, disk and model in one place. CPU and memory change live; disk is a real, enforced per-agent quota on Linux hosts (on macOS v1 may use a documented limit plus usage monitoring with a warning and a hard stop); changes that need a restart ask for confirmation and happen only when the agent is idle. Values persist and are re-applied on every recreate.
- **Lay off:** needs the agent's name typed as confirmation; offers a workspace archive first and aborts if the archive fails; removes container, storage, disk image; removes it from all rooms; keeps its notes in a retired area; **keeps all conversation history**.

## 5. Credentials an agent gets
- Its own platform token: unique, unguessable, revocable, never reused. Removing an agent revokes it; re-hiring a name issues a new one. The server derives the sender from the token; a spoofed sender field is ignored.
- The owner's subscription token for the agent's own provider only (environment variable); an agent never receives another provider's token. API keys are stripped everywhere. Connected agents receive no owner token of any kind.
- Optionally a code-hosting credential chosen by the owner **per agent or group**, scoped to specific repositories and read-only by default; supervised agents that commit or merge get a write-scoped one for their own repositories only. No credential is shared by default, and the owner can exclude agents (for example by name prefix). External and host-session agents never get it.
- Agent instructions state the policy for dangerous operations (force-push, deletion, deploys) and the hard stops (06).

## 6. Health and fleet operations
- Per-agent health (container running, service answering, last seen, last reply), fleet status and statistics, log access, a shell into a container, a check that every agent can reach its code host, and a doctor command that diagnoses the whole stack.
- Operator command-line behaviors needed: create and list agents, send a message as the owner, read an agent's log, open a shell in a container, search history, recreate one or all agents, lay off (typed confirmation, no force flag), restart (stack, server only, or agents), health check and statistics, link a host session, status, up, down, autostart. Nothing can post as another agent.

## 7. Failure behavior
- A failed turn posts a visible system notice naming the agent and the error; the conversation continues.
- A turn never loses messages: delivery positions advance only after a successful turn.
- A turn interrupted by a restart is retried at most twice from stored state. A retry may repeat tool side effects; the agent is told it is a retry and must check before repeating actions.

## 8. Acceptance (examples)
- Hire an agent through the wizard; it appears in the sidebar, answers a DM, and survives a restart with memory intact.
- Lay off an agent: its history remains readable; its name can be reused only as a brand-new agent.
- An agent excluded from the code credential has no credential mount and cannot clone private repositories.
