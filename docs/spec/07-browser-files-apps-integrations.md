# 07 Live browser, secrets, apps, host sessions, external agents

## 1. Agent browser
- Each agent can have its own full web browser, with a **persistent profile on its storage** (logins survive), that the agent drives through a standard automation tool and that the owner can watch and take over. Takeover must be enforceable by the platform.
- **Active detection:** a session is "active" if the agent issued a page command in the last 60 s, the human holds control, or a help request is pending. Mere connection does not count. The server watches all agents' sessions about every 2 s and pushes events.
- **Inline view:** when active, a live view appears inside the conversation attached to the agent's current turn (in its DM and in rooms where it works). Sidebar dot and header chip show browsing in other conversations. After two quiet polls (never while the owner holds control) it freezes on the last frame and collapses to a "browser session ended" row that can re-expand.
- **Owner controls:** take control and hand back with a note, type into the focused field, restart browser, expand, pop out to a floating window, a header button to mount the view by hand. While the owner holds control the proxy refuses the agent's input, navigation and tab actions.
- **Agent help request:** the agent asks for human help with a reason and waits for hand-back. Refused while tainted.
- Remote viewing must not require publishing extra ports, is restricted to the owner, and degrades to screenshots if live view fails. Members never.

## 2. Secrets vault (owner)
- The owner stores secrets (logins, tokens). The owner grants individual entries to individual agents. An agent can use only its granted entries via its tools; all vault routes are refused during a tainted turn. Secrets never appear in logs, replies or the repository. Every vault route is owner-only; a member, a viewer, an agent and the service token get the refusal of a route that does not exist. Adding, changing, removing or sharing an entry writes an audit row (field names and ids only, never a value), and so does every use (04, D94: the code is asked once, at sign-in, not per action). The list of entries never holds a secret.

### 2.1 Passwords (D122; owner only)
- **Where:** a top-level sidebar item, "Passwords", shown to the owner only. Settings does not link to it. The page is the only place a secret is typed in.
- **The list:** one row per saved login or code-host token with the site (its host, else the entry's name), the name, the account, which agents may use it, and when and by which agent it was last used (2.2). A search box filters by site, name, account or agent name. **Add password** (and **Add code-host token**) open a form; the site a login signs in to is required, and cannot be removed once saved.
- **A row opens into its panel:** edit (site, account, secret), the agents as switches (each switch saves at once; an agent that has sudo in its container is not offered a password, and the HR agent and external agents are not offered a code-host token, D66 and D71), and Delete, which asks first.
- **Never shown again:** the page never shows, returns or keeps a password after it is saved. An edit that leaves the secret field empty keeps the stored one. No list or write response holds a secret.
- **Empty state:** with no entries the page explains what the vault is for: agents use a login without ever seeing it, only the agents the owner picks may use it, and every use is audited.

### 2.2 Last used (D122)
- Each entry in `GET /api/vault` may carry `lastUsedAt` (an ISO time) and `lastUsedBy` (the agent's id); both are present together or absent.
- The server sets them when a `vault_get` hands out the secret and when a `vault_fill` ends `filled`, from the same event the audit already records. A refusal never sets them: not a tainted turn, a missing site, a failed hold to the site, or a grant the agent does not have. The owner editing an entry does not set them. Write routes do not return them; the page keeps what the list had.
- Agents never see them: `vault_list` gives an agent only the service name, account and URL of the entries granted to it.

### 2.3 Asking for a login the agent does not have: `vault_request` (D122; status: built on branch `vault-request`, not merged)
- **What:** when an agent needs a login it has no grant for (or none exists), it calls `vault_request` with the **site** it needs (an `https` address only, kept as its origin: scheme, host and port; `http` and addresses with a user name are refused) and a short **reason** (plain text, at most 300 characters). It never asks for, receives or sends a password: the tool returns only that the request was made.
- **Where it lands:** in Needs you (05) as one item whose title the server writes itself, "Add a password for <host> for <agent>", with the reason as its body and the agent's site as the request's `site`. The agent cannot set the title. The card shows the requested site plainly, marked as asked for by the agent, because the agent chose it: a manipulated agent can ask for a lookalike address, and the owner must be able to see that before typing a password for it.
- **Opening it:** the card opens Passwords with the add form filled with that site, and the agent's grant pre-selected. The grant is **saved only when the owner confirms the form**, never by opening the item (the switches on an open entry save at once, so the card does not reuse them). An existing entry is matched only on the exact same origin; a lookalike host never matches. If one matches, the card opens it with the grant offered the same way.
- **Answered by the grant, never by hand:** the item cannot be answered like other requests (`POST /answer` is refused, 400), so no one can type a password into the inbox. It is answered when the owner saves an entry for exactly that origin with the agent granted; the agent is told, and the notice never holds a secret. It can be dismissed like any request (05).
- **Rules it keeps from 05:** it counts toward the agent's 10 open requests and 20 asks per hour; unknown keys are refused; it never blocks the agent; an agent cannot answer, snooze or dismiss it. The request text never changes after creation. An agent asking for the same site while one is open gets the open request back, not a second one.
- **Tainted turns:** refused, like every other vault route. An agent handling a member's message cannot ask for a login.
- **Audit:** the ask, the answer and any dismissal write audit rows holding the request id, the agent and the site's origin, never the reason's text or any secret.
- **Not allowed:** it does not create the entry, grant it, or read the vault.
- **Hook list:** the tool is covered, so the commander's Mac hook run applies before release.
- **Acceptance:** a request creates one open item with the host and agent in its title; the card shows the agent's site and pre-selects the grant without saving it; saving the entry with the grant answers it; a typed answer is refused; a lookalike host does not match an existing entry; a tainted turn is refused; no password appears in the request, its answer, the notice, the audit row or the agent's tool result; a second request for the same open site returns the first; a member cannot see the item.

## 3. Apps / connectors
- Per-agent optional apps installed into that agent's storage (never the shared image): a desktop environment, a chat app on the live display, a browser extension. The owner logs in by scanning a QR code in the live view. Apps are read-only for the agent by explicit rules in its instructions (never send, reply, delete, pay, add contacts). Registry with install/start/stop actions in the owner's Manage panel.

## 4. Host session agents
- Link an existing AI session running in a terminal multiplexer as an agent: the platform types messages in (long text by file pointer), reads the reply and tool activity from the session transcript once idle; falls back to the screen. Shown with a neutral "HOST" tag. Only explicitly linked sessions are touched; a configurable deny list names host sessions that can never be linked (the owner fills it; the default is empty).
- Risk: it runs as the owner with no sandbox. The UI must stay bound to loopback or behind the authenticated tunnel; the product warns clearly. A message from another agent is typed like a user message.
- Each linked agent gets host-side tool wrappers (remember, recall, read room, send, promise, share/fetch file, DM another agent) using its own platform token.

## 5. External agents
- Several external agents may exist, each with its own identity, token and deny list. A remote client (no container) polls an inbox on a separate private, token-authenticated listener bound only to a private-network or loopback address. It acts as one fixed identity, has a deny list of agents it cannot see, is rate-limited, audited, and never receives the code-hosting credential. Messages and "working" status flow both ways.

## 5b. Connected (third-party) agents
- A **connector** links one third-party agent service. The owner adds it, gives it its credential and names the agent. **Connector credential types:** the service's own interactive sign-in (a browser-free login or device code run from the command line), or a token or key that the service issues for this use. It is stored like a provider token (09.1: own file, mode 600, outside the repo), not in the owner's secrets vault of 07.2, is used only by that connector's adapter, and is never given to any agent. Connectors that need a browser session on the service's website are out of scope for v1. It then appears in the sidebar with a neutral tag naming its service, and can be put in rooms and messaged like any agent.
- **Sessions:** the platform opens a separate session or thread with the service for each conversation the agent is in and resumes it on later turns (03.1). Removing the agent from a room ends that room's session.
- **What leaves the machine:** only the messages delivered into the agent's own turns and its memory block (03.2). Creating a connected agent asks the owner to confirm that its direct message will be sent to that service; adding it to a room asks the owner to confirm that the room's messages posted from then on will be sent. It gets **new messages only**: no room history from before it joined, and a fresh session (04.5) is never seeded with messages from before it joined. Conversations it is not in are never sent.
- **Limits:** it has no container, no browser, no vault, no code-host credential and no platform tools in v1; it can reply, and its replies are stored and routed like any agent's. Its messages are tainted (04.5). Rate limits, budgets and pause apply. Every call is audited without message text.
- **Memory:** it has no memory tools, so it writes no notes; the platform builds its memory block from the stored record (03.2). The owner may edit its notes in Manage.
- **Failure:** an unreachable service or expired login posts a system notice naming the agent; the conversation continues and delivery positions do not advance.

## 6. Code-host credential
- Credentials are per agent or group and repository-scoped (see 02.5). Commits are attributed to the agent. A check confirms each agent can reach the host from inside its container.
- **GitLab (D73 as amended, #1017):** the owner adds a GitLab token on the Passwords page (GitLab, server `gitlab.com` or their own as `host[:port]`/IPv4, user name `oauth2` unless they enter another). An agent without sudo gets it like any token. Before it goes to an agent with sudo, Orcie checks it with that GitLab server: on save, on a change, when the grant is made, and again every hour. Only a project or group access token whose scopes stay within read_repository, write_repository and read_api (api only if the owner ticked it) passes. read_api is what lets Orcie ask GitLab for the token's user; the Passwords page tells the owner to give the token the Developer role, not Maintainer, so it can't read CI/CD variables through the API.
  - *Scenario:* the owner saves a personal GitLab token for `git.corp.internal:8443` and grants it to dev-root, which has sudo. The grant is refused: "This GitLab token can't be given to an agent with sudo: it's a personal token…". The entry shows the same check. Granted to an agent without sudo, its git signs in as oauth2. If that agent is later given sudo, its next `git push` fails, and the turn shows `no credential: token_scope:personal`, so the agent tells the owner why. An unreachable server, an expired token or wider scopes are refused the same way, each with its reason.

## 7. Files and attachments: see 03.5.

## 8. Acceptance
- A tainted turn cannot request browser help or read secrets.
- Owner takes control; the agent's navigation attempts are refused until hand-back.
- A member cannot open the live view.
