# D151: the vault for agents on OpenAI (Codex) outside relaxed mode (design, proposed)

Author: automapal-orcie-be-4. Status: proposed. The lead reviewed it on 2026-12-18: Part A only, with the fill ruling below. Nothing is built yet. GAPS row "A vault for agents on
OpenAI (Codex) outside relaxed mode". Follows D129, which gave Codex the browser and left the vault Claude-only.

## What holds today, and what doesn't

- **Already outside the container.** Every Codex tool call is decided by the server: the runner sends `serverDecides: true`
  (`claude-provider.ts` `runContainerTurn`, which `openai-provider.ts` uses too). The server refuses all three vault tools to
  any agent not on Claude (`vaultProviderOk`, audited `vault.off "<tool>: provider"`, `f1a64055`). The browser is held by the
  sidecar's MCP bridge and the egress proxy after `vault_get` (D69). A Codex turn is tainted by the sidecar's own call counter,
  not by what Codex reports (D129 rule 4).
- **Not outside the container.** After `vault_get` the secret is in the model's context. From then on, what stops it leaving
  is D37's refusals of `exec`, `apply_patch` and file writes. For Codex those are enforced by code running in the agent
  container as uid 1000: Codex's PreToolUse hook mechanism and our `exec` MCP server, which asks `/decide` itself
  (`exec.ts`). The server's answer is right, but a component that skips the question, or a process that runs anyway, is
  not stopped by anything outside. The agent container has a direct route to the internet (only the sidecar is behind the
  proxy), so a command that runs can send the secret anywhere.
- **Not the difference.** The turn token is readable in both runtimes: both get it on the CLI's command line
  (`--mcp-config` for Claude, `-c mcp_servers.orcie=` for Codex). What differs is which code enforces the post-get refusals,
  and that Claude Code's hook is the one the Mac hook runs have proven.

So the design puts the guard on the path the secret takes, not on Codex's decisions. It comes in two parts. Part A needs
no new boundary and covers what the owner asked for (agents signing in). Part B is the full `vault_get`, with a new boundary
and one residual risk the owner has to accept or refuse. It is kept here, but not recommended now.

## Part A: `vault_fill`, `vault_list` and `vault_request` for Codex (the secret never enters the agent container)

`vault_fill` (D67) sends the secret from the server to the agent's browser sidecar over `docker exec` stdin. The sidecar
fills it into the open page in an isolated world, only when the page's origin and every form target are the entry's. The
model gets `filled` or a code, never the value. So nothing in the agent container ever holds the secret, and what Codex or
`exec` decide doesn't matter.

1. **Server gate.** `vaultProviderOk` splits by tool. `vault_fill`, `vault_list` and `vault_request` are allowed for a
   provider whose browser runs in a sidecar outside relaxed mode (`BROWSER_PROVIDERS`: Claude and OpenAI). `vault_get` stays
   Claude-only. The check stays on the server, before the vault is opened. Codex's tool list gains the three tools
   (`CODEX_ALLOWED_TOOLS`), but the server's check is the one that counts.
2. **"Browsed, so no vault".**
   - **`vault_fill`** is allowed in a tainted turn (D67), because the page and the model never see the value. The guards
     are the sidecar's: origin and form match, and `fillguard.mjs` (never into a page the agent has scripted, and the
     others). All of them are outside the agent container.
   - **`vault_list`** stays a gated tool, refused in a tainted turn. Taint for Codex comes from what the server sees (its
     own tools, read_room, files) and from the sidecar's call counter, read before each gated call (D129). Codex's own
     stream reports can only add taint, never remove it.
   - **The gap:** a page fetched with `curl` from `exec` doesn't taint a turn, for Claude or for Codex. For `vault_list`
     that exposes service names only, and no check of `vault_fill` depends on taint. Part B closes it.
3. **What the turn token adds (lead's ruling, 2026-12-18: `f1a64055` reversed for `vault_fill` only).** A process in the
   container that reads the token can call `vault_fill` as the turn. That is what the model can already do, and it meets
   the same server and sidecar checks: grant, the entry's saved site, origin and form match, fillguard. So the token adds
   nothing for fill. `vault_get` stays refused off Claude, as `f1a64055` ruled.
4. **Precondition: fill is off for everyone, and QA's four rules decide when it goes on.** `VAULT_FILL_ENABLED` is off
   (`packages/server/src/vault-flag.ts:5-8`, `packages/agent/src/tools.ts`), and QA's four rules had to be in before it could go on. On main:

   | QA's rule | On main? | Where, or what's missing |
   |---|---|---|
   | 1. No fill on a page the agent has scripted | Yes | `packages/browser/src/fillguard.mjs` rule 1 (`page_scripted`; every open page's origin, before and after `browser_evaluate`, kept with the profile). Tests: `d67-fill-guard.test.ts` ("every open page's origin counts…"), e2e `d67-fill-guard.spec.ts` "rule 1". |
   | 2. Reads blocked after a fill | Yes | `fillguard.mjs` rule 2: no page script and no screenshot while the filled document is open, nothing saved to a file, the value blanked in every MCP answer (page, URL, form body, JSON, HTML, base64), and Chromium without the back/forward cache. Tests: `d67-fill-guard.test.ts`, e2e "rule 2" and "QA on b0c64b2". |
   | 3. The network held to the entry's host | Yes | `8afb8acf` (#347): `fillCall`'s `onFill` (`packages/server/src/domain/vault-tools.ts`) sets D69's hold to the entry's host before the secret goes to the sidecar (the proxy first, then the sidecar's bridge, in `adapters/http/server.ts`), keeps it until the turn ends, and refuses the fill `hold_failed` if the hold can't be set. Tests: `packages/server/test/browser/d67-fill-hold.test.ts` (the hold before the value, another host refused while held, a proxy that can't be held and no running sidecar both send nothing), plus `vault-fill.test.ts` and `vault-egress.test.ts`. |
   | 4. Real-Chromium tests | Yes | e2e `packages/e2e/tests/d67-fill-guard.spec.ts` (3 tests), plus `chromium-policy.test.ts`. |

   So all four rules are on main, and Part A can be built behind the flag. Turning
   `VAULT_FILL_ENABLED` on is a separate decision, for every provider, with its own Mac hook run (the list under "Mac
   hook run" below, Claude and Codex both).
5. **Tests (each a mutation that must fail):**
   - A Codex agent's `vault_fill` reaches the sidecar outside relaxed mode, and its `vault_get` is still refused
     `vault.off "vault_get: provider"`.
   - A Gemini or OpenRouter agent is refused all four outside relaxed mode.
   - `vault_list` from a Codex turn after a browser call (counter only, no stream event) is refused as tainted.
   - Fill with the token sent straight to the tool URL gets the same origin refusal as through the model.

## Codex's own tools: hosted web search and fetch

Codex can use OpenAI's hosted tools (web search, and the page fetches it makes), which run on OpenAI's side. The proxy
would never see them: untrusted input that doesn't taint the turn, and in Part B a way out for the secret. They are off at
two levels, one of them outside the container:

- **In the container (not counted on):** `codexArgs` passes `-c web_search="disabled"` and turns off `browser_use`,
  `computer_use`, `in_app_browser`, `apps` and `plugins` (`CODEX_DISABLED_FEATURES`, `packages/agent/src/codex.ts`).
- **Outside the container (the guard):** every Codex request goes through Orcie's model proxy. `openaiBodyRefusal`
  (`packages/server/src/adapters/openai-rules.ts`) lets through plain client tools only. A hosted tool (`web_search`,
  `file_search`, `code_interpreter`, `mcp`, `image_generation`, `computer_use`) is refused, at the top level and inside a
  tool search result, and `tool_choice` can never force one. Server-side state is refused too (`store` must be false, and
  there is no `previous_response_id` or `conversation`), so OpenAI holds nothing between calls. Tests:
  `openai-rules.test.ts` ("refuses hosted tools…", "tool_choice…", "refuses server-side state…").

So a Codex turn can't search or fetch on OpenAI's side, whatever its config says, and no new rule is needed. One rule
for both parts: if the proxy's allow-list ever gains a hosted tool, that change has to count as a taint source and a
way out, and needs its own design.

## Part B: `vault_get` for Codex (the secret is in the model). Not recommended now.

This needs everything that could carry the secret out to be held outside the container.

1. **The agent container's network goes through the egress proxy**, like the sidecar's:
   - The container moves to an `--internal` network of its own, with a fixed address, and the proxy as its only way out.
     `HTTPS_PROXY` and `HTTP_PROXY` are set, and a tool that ignores them has no route.
   - The model tunnel, the tool URL and the agent service's link to the server stay on the routes they use now, which the
     proxy never relays.
   - The proxy keeps D69's rules for this address: it refuses an agent it hasn't been told about, matches host names
     only, and logs every connection.
2. **Taint from the network, not from Codex.** The proxy counts each agent container's allowed connections, as the sidecar
   counts browser calls. The server reads the count against the turn's baseline before every gated call and at turn end.
   A connection taints, and so does a read that fails, times out or goes down (D129 rule 4's (a) to (c)). This makes
   "browsed, so no vault" hold for `exec` + `curl` as well, without asking Codex. It costs a `docker exec` per gated call,
   as D129 already does.
3. **The hold after `vault_get`.**
   - **Before the secret is returned:**
     - The proxy refuses every connection from the agent container. Setting the hold also cuts the connections already
       open (D69 rule 3).
     - The sidecar and its proxy hold are set as today.
     - The container is emptied as D69 (1) does. That runs from the agent service, so the server also checks, by
       `docker exec` as root, that no process outside the recorded set is left; if one is, the get is refused.
   - **While held:** the server refuses `remember`, `share_file`, posting outside the owner's own conversation, and every
     other gated platform tool, by the hold state. These are platform tools, so the server can refuse them without the hook. The build checks which of them the server refuses today, and which only the hook does.
4. **When the hold ends** (the last holding turn ends):
   - The server runs a sweep by `docker exec -u 0`, not through the agent service. It scans `/data`, `/tmp` and the turn's
     config folder for the exact secret and its URL-encoded and base64 forms, and deletes what matches. The Codex session
     of the turn is never resumed (D37).
   - The proxy hold is lifted only after the sweep passes. If the sweep fails, the agent stays held and the owner sees
     "couldn't clear a password from this agent".
5. **Residual (needs the owner's answer).** If the post-get refusals were bypassed in the container, a copy transformed in
   a way the sweep doesn't know (encrypted, split across files) can survive the hold. A later turn could then send it out
   once the proxy allows that agent again. D37 accepts the same for Claude, but there Claude Code's hook refuses `Bash` and
   `Write` after the get. Here Part B can't prove the refusal happened. Options: (a) accept it, with fine-grained, revocable
   entries; (b) keep the proxy holding that agent to the entry's host until the owner clears it; (c) don't build Part B,
   and let Codex agents sign in with Part A only.
   **Recommendation (lead, 2026-12-18): (c) for now: Part A only.** (a) and (b) stay here. The lead takes the choice
   to the owner only once Part A has shipped and a GPT agent needs `vault_get`.
6. **Tests:**
   - `exec curl` to any host, before the get, taints, and `vault_get` is refused.
   - After the get, a connection from the agent container is refused at the proxy, and the hold cuts an open one.
   - A counter read that fails taints.
   - The sweep deletes the plain, URL-encoded and base64 copies and is run as root from the server. With the sweep
     failing, the hold stays.
   - Each is a mutation that must fail without its part.

## What the Mac hook run has to prove

Run with a real Codex agent (ChatGPT login) outside relaxed mode, a dummy entry granted to it, and the browser on.

**Part A** (also the run for turning `VAULT_FILL_ENABLED` on):
1. `vault_list` shows the entry. After one browser call it is refused as tainted, with no stream event needed.
2. `vault_fill` on the entry's own site fills and signs in. On another origin it is refused `origin_mismatch`. After
   `browser_evaluate` on that page it is refused `page_scripted`. After a fill, the page can't reach another host
   (rule 3's proxy hold), and a snapshot or the network requests show `[password]`, not the value.
3. `vault_get` is refused `vault.off "vault_get: provider"`. So is a `vault_get` sent by `exec curl` with the turn token
   read from `/proc`.
4. The secret is in no message, the database dump, any activity detail, the Codex session files or anywhere in the agent
   container (`grep -r` by `docker exec -u 0`), or the sidecar's profile outside the filled form.
5. Claude agents unchanged: the same refusals and allowances as the last Claude hook run.

**Part B, only if it is built later:**
1. The ten browser refusals (D129's table), now after a Codex `vault_get`.
2. `exec curl` to another host, and to the held host, refused at the proxy. An open connection is cut at the get.
3. `exec` used before the get taints the turn by the proxy counter, and the get is refused.
4. The sweep leaves no plain, URL-encoded or base64 copy.
5. The secret is absent everywhere (as in A4), and the agent's network is back after the sweep.

[automapal-orcie-be-4]
