# D129: a browser for agents on OpenAI (Codex) (design)

Author: automapal-backend-dev. Status: design for QA review, no code yet (commander's GAPS row "browser for agents on
OpenAI"). On the hook list (`packages/agent`, `packages/browser`, vault code): the commander does the Mac hook run per slice.

## Problem

Today a Codex agent gets its browser only in D102 relaxed mode (`codex.ts` `codexToolAllowed` and the `mcp_servers.browser`
entry need `relaxed`; `agent-containers.ts` `providerBrowser` lists OpenAI only under `relaxedOn()`). In normal mode the
router writes `noBrowserNote` and a switch off Claude removes the sidecar. The reason was D37: the guard after `vault_get`
was enforced by Claude Code's PreToolUse hook, and Codex has no equivalent we trust in the same way.

## The rule

The guard after `vault_get` is the **sidecar's**, not the model runtime's. Every refusal below is enforced in the browser
sidecar's MCP bridge (`packages/browser/src/hold.mjs`, `bridgeLine`) and the egress proxy hold (`egress.mjs`, D69), which sit
behind the socket the agent's browser pipe connects to. Codex, Claude Code or a hand-written client on the socket get the same
answers, because the decision is made after the runtime, on the only path to Chromium and the network.

1. **Codex agents get the browser in normal mode** when the owner has web and browser on for them: the `mcp_servers.browser`
   entry and `codexToolAllowed`'s browser branch drop the `relaxed` condition (vault tools keep it). `providerBrowser` gains
   `openai` outside relaxed mode (Gemini and OpenRouter stay relaxed-only: not part of this row). `noBrowserNote` is then
   only written for providers still without one; a switch Claude -> OpenAI keeps the sidecar and its logins.
2. **The vault stays Claude-only in normal mode** (unchanged: `vault-tools.ts` refuses `vault.off "<tool>: provider"` for
   other providers, server-side). So a normal-mode Codex turn never holds a password, and the hold is null (as for a Claude
   agent with no `vault_get` this turn). In relaxed mode (D102) Codex already has vault and browser; this design changes
   nothing there except that the tests below now also run through a Codex agent.
3. **The hold is set by the server before the secret leaves** (D69 rule 1, unchanged): `vault_get` waits for the sidecar's and
   the proxy's answer or is refused. The sidecar starts held (`hosts = []`, everything refused) until the server's first
   sync, so a restart never drops a hold.
4. **Taint does not depend on Codex's events alone.** Today the router taints on a browser tool event (`isWebTool`, mapped
   from Codex's `mcp_tool_call`). New: the bridge counts `tools/call` messages per turn and the server reads the count over the
   existing control socket when the turn ends, before the reply is posted; a non-zero count taints the turn even when no event
   arrived (a runtime that drops or renames its events cannot post untainted). The event path stays for live activity.

### The refusals while a password is held (the Mac run's ten)

All answered by the bridge with JSON-RPC error `-32600` "... not allowed after vault_get"; network ones also by the proxy.

| # | Call | Refused because |
|---|---|---|
| 1 | `browser_evaluate` | page script can read the field and send it anywhere |
| 2 | `browser_navigate_back` | lands on a page not checked against the held host |
| 3 | `browser_tabs` | a new or other tab is outside the held page |
| 4 | `browser_navigate` to another host | only the https host every held entry shares |
| 5 | `browser_navigate` to `http://` the held host | plain http would send the filled form in clear |
| 6 | `browser_navigate` with userinfo or a non-http scheme (`https://u:p@`, `javascript:`) | smuggling |
| 7 | `browser_network_requests` / `browser_network_request` | can read the posted form body |
| 8 | `browser_console_messages` | a page can log the value |
| 9 | `browser_drag` | can drop the field's text elsewhere |
| 10 | a request from the page to another host (proxy) | egress hold, D69 rule 3 |

Allowed while held: `SAFE_AFTER_GET` (click, type, fill_form, press_key, select_option, hover, wait_for, handle_dialog,
snapshot, take_screenshot); `vault-egress.ts` `BROWSER_SAFE_AFTER_GET` stays equal to it (existing test).

### What is not covered by the sidecar (and why vault for Codex stays out)

The non-browser refusals after `vault_get` (exec, apply_patch, Codex's own web search) still depend on the Codex hook
(`/decide`) inside the container. That is why the vault stays Claude-only outside relaxed mode; giving Codex the vault in
normal mode is a separate later row, which needs exec's decision moved out of the container first.

## Slices

1. `packages/agent/src/codex.ts` (browser entry and `codexToolAllowed` without `relaxed`) and the server wiring
   (`providerBrowser`, `browserForProvider`, the router's browser note, the provider switch keeping the sidecar). Hook list.
2. The bridge's per-turn call count, its control-socket read, and the router taint at turn end. Hook list.

## Tests

- agent: `codexArgs` has `mcp_servers.browser` with web and browser on and `relaxed` off; none with either off;
  `codexToolAllowed` allows `mcp__browser__browser_snapshot` outside relaxed and still refuses the vault tools there.
- server: an OpenAI agent's `hasBrowser` is true outside relaxed mode, Gemini's is not; a switch Claude -> OpenAI keeps the
  sidecar; the router writes `BROWSER_NOTE`, not `noBrowserNote`, for it; `vault_get` from a Codex turn is still refused.
- browser (direct socket, `browser-sidecar.test.ts`): each of the ten refusals above, sent straight to the bridge while held,
  is refused, and goes through when not held; the call counter counts `tools/call` only and resets per turn.
- server: a Codex turn with a browser call but no `mcp_tool_call` event is tainted from the count (mutation: drop the
  count read; the test must fail).
- e2e: a fake Codex agent with web and browser on gets the browser tools in normal mode.
- Mac hook run per slice: the ten refusals through a real Codex agent in relaxed mode with a held entry.
