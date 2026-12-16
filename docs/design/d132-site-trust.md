# D132: site trust (design)

Author: automapal-backend-dev-2. Status: design for QA review before code. Builds on the D132 row (`987299e3`).

## Today
Any web or browser tool event taints the turn at once (`isWebTool` then `taintNow()` in the router), and for runtimes that don't report browser events the sidecar's call counter does the same (D129 rule 4). Nothing looks at where the content came from. D132 changes what taints, not what a tainted turn may do.

## What counts as trusted
`trusted(origin, ctx) = fail closed`. An origin is `https://` + exact host (+ port if not 443), compared in punycode, lower-cased, no trailing dot. Never a parent domain, never http, never an IP literal, never `userinfo@`. Three sources:
1. **Given by the owner** (per conversation turn, not stored): https URLs found in the *owner's own* messages of the unseen batch the turn claims (`senderRole==="owner"`, not tainted, not from a member, peer, guest, agent, quoted page or tool output), and each vault entry's login site for this agent (D37 grants). A given origin also gets the carve-outs below (a vault login site's mail/docs surfaces stay untrusted).
2. **Built-in list** in `packages/server/src/domain/site-trust.ts`: a short list of origins whose pages are not user-written (docs and vendor sites, such as docs.python.org, developer.mozilla.org). An origin whose main pages are user-written (github.com, wikipedia, reddit, youtube) is not on it. Each entry may carry **carve-outs** (path prefixes) that stay untrusted; carve-outs only narrow, never widen. The list and carve-outs live in code with a test table (every entry, every carve-out, lookalikes).
3. **Workspace list** (`trusted_sites` table, Settings): added only by the owner or a co-owner approving the card below; editable, audited (`site.trust_add` / `site.trust_remove`, with who and the origin). Same carve-out rules do not apply (the owner chose the whole origin).

## What is judged
Not the tool call, the **loads**. The browser sidecar already sees every navigation. It gains a command `origins` that returns, since the last call, the list of `{origin, top: bool}` for every document and **every frame** the browser loaded, after redirects (final URL), plus the origin of a download if any. Cross-origin iframes and embeds count (QA). WebFetch's final URL after redirects is judged the same way (the fetch path reports the final origin). Judged per load: **one untrusted origin taints the turn**.

Fail closed: no report, a failed or late read, a malformed origin, a non-https origin, an unknown frame, or a count mismatch means untrusted. When the sidecar has no `origins` (older sidecar) behaviour is today's: tool use taints.

Where it runs: a `taintOnLoad` check next to `checkCalls` in the router. `taintNow()` is no longer called by the tool event for browser tools when the sidecar reports origins; it is called when the check finds an untrusted or unreadable origin. Web search (`WebSearch`) always taints (search results are user content). Unknown tools: unchanged.

Timing: the check runs after each browser tool call completes and at turn end; a page's content reaches the model only through a tool result, so taint must be set before the result is returned to the model. The router holds the result until the origin report for that call has been read (as the call counter does today); on timeout it taints.

## The approve card (3)
For a navigation to an origin not trusted, the agent may call `request_site_trust(origin, why)` (new tool, gated like `request_browser_help`): it posts an owner-only card in the turn's conversation showing the **exact origin in punycode and as decoded Unicode side by side**, with Approve / Deny. The agent's `why` is shown only if the turn is untainted (D45). Approval by the owner or a co-owner session saves the origin to the workspace list (audited); it never applies to the turn that already loaded content from it. Rate limit: 6 requests a day per agent; at most 200 entries in the list.

## Untrusted turns
Unchanged rules, plus the change the owner asked for: instead of "reply go" they get a **Send / Discard** card for the outgoing message (frontend; the server stores the held message as a draft the owner confirms). Untrusted turns still can't message agents.

## API and storage
`GET/POST/DELETE /api/site-trust` (owner or co-owner, two-step signed in, CSRF, audited; API keys and peers refused). `trusted_sites(workspace, origin, added_by, at)`. Contract types in `packages/contract`.

## Slices (each needs the commander's Mac run: taint, router, browser)
1. `site-trust.ts` (origin normalizer, built-in list, carve-outs, decision function) with the full test table. No behaviour change.
2. Sidecar `origins` command, plus the router judging it. Behind the existing relaxed/non-relaxed rules; fail closed.
3. Workspace list: table, routes, audit, Settings API.
4. `request_site_trust` tool, card, punycode display.
5. Send/Discard card (with frontend).

## Tests
Origin normalizer: IDN/punycode lookalikes, trailing dot, port, userinfo, `http`, IP, uppercase, parent domain not matching, `a.example.com` vs `example.com`. Judging: trusted top with an untrusted iframe taints; redirect from trusted to untrusted taints (judged on the final URL); no report taints; late report taints; only owner text gives a site (member, peer, guest, agent, tainted owner-quoted text do not); carve-out narrows; list edit by agent/API key/peer refused; audit written, no `why` of a tainted turn stored. Mutations: drop frame check, judge before redirect, accept parent domain, accept member URLs.
