# 07 Live browser, secrets, apps, host sessions, external agents

## 1. Agent browser
- Each agent can have its own headless-capable browser (real windowed browser on a virtual display inside its container) with a **persistent profile on its storage** (logins survive). Agents drive it through a standard automation tool; the platform proxies access so it can be taken over.
- **Active detection:** a session is "active" if the agent issued a page command in the last 60 s, the human holds control, or a help request is pending. Mere connection does not count. The server watches all agents' sessions about every 2 s and pushes events.
- **Inline view:** when active, a live view appears inside the conversation attached to the agent's current turn (in its DM and in rooms where it works). Sidebar dot and header chip show browsing in other conversations. After two quiet polls (never while the owner holds control) it freezes on the last frame and collapses to a "browser session ended" row that can re-expand.
- **Owner controls:** take control and hand back with a note, type into the focused field, restart browser, expand, pop out to a floating window, a header button to mount the view by hand. While the owner holds control the proxy refuses the agent's input, navigation and tab actions.
- **Agent help request:** the agent asks for human help with a reason and waits for hand-back. Refused while tainted.
- Remote viewing uses a screen-sharing relay over a websocket through the container (no published port), restricted by Origin, Host and loopback; falls back to screenshots. Only the owner can view or control. Members never.

## 2. Secrets vault (owner)
- The owner stores secrets (logins, tokens). The owner grants individual entries to individual agents. An agent can use only its granted entries via its tools; all vault routes are refused during a tainted turn. Secrets never appear in logs, replies or the repository.

## 3. Apps / connectors
- Per-agent optional apps installed into that agent's storage (never the shared image): a desktop environment, a chat app on the live display, a browser extension. The owner logs in by scanning a QR code in the live view. Apps are read-only for the agent by explicit rules in its instructions (never send, reply, delete, pay, add contacts). Registry with install/start/stop actions in the owner's Manage panel.

## 4. Host (Mac) session agents
- Link an existing tmux-hosted AI session as an agent: the platform types messages in (long text by file pointer), reads the reply and tool activity from the session transcript once idle; falls back to the screen. Tag shown as "MAC". Only explicitly linked sessions are touched; a deny list (configurable, with hard-coded entries) keeps manager sessions unlinkable.
- Risk: it runs as the owner with no sandbox. The UI must stay bound to loopback or behind the authenticated tunnel; the product warns clearly. A message from another agent is typed like a user message.
- Each linked agent gets host-side tool wrappers (remember, recall, read room, send, promise, share/fetch file, DM another agent) using its own platform token.

## 5. External agents
- A remote client (no container) polls an inbox on a separate private, token-authenticated listener bound only to a private-network or loopback address. It acts as one fixed identity, has a deny list of agents it cannot see, is rate-limited, audited, and never receives the code-hosting credential. Messages and "working" status flow both ways.

## 6. Code-host credential
- One shared read-only credential can be mounted into container agents; the owner can exclude agents by name prefix. Commits are attributed to the agent. A check confirms each agent can reach the host from inside its container.

## 7. Files and attachments: see 03.5.

## 8. Acceptance
- A tainted turn cannot request browser help or read secrets.
- Owner takes control; the agent's navigation attempts are refused until hand-back.
- A member cannot open the live view.
