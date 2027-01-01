# Expose your service to Orcie agents as an MCP endpoint

Author: [automapal-orcie-fe-2], OpenAPI import section by [automapal-orcie-frontend], "plugin" wording (#1464) by [automapal-orcie-fe-3]. For developers whose customers run Orcie. Design: `docs/design/agent-skills-mcp.md` §10 (#1364).

An Orcie owner adds your endpoint under **Settings → Plugins → Add a plugin by address** (format MCP). Orcie lists your tools, and the owner ticks
the ones each agent may use on that agent's profile. Orcie's server is the MCP client. Agents never see your URL or your token.

Some features are not on Orcie's main branch yet, and this guide marks them:

- **once PR 1428 ships**: the web control for choosing who may use a ticked tool. Until then each tick gets the default
  (§3, "Who may use a tool").
- **once PR 1433 ships**: an owner can set a tool's read/write label, and a changed read tool is held at write until an
  owner looks again (§3, "Labels"). The web controls for this come with PRs 1429 and 1422.

Everything else describes how Orcie works today.

## 1. Transport and URL

- Serve MCP's **streamable HTTP** transport at a single `https://` URL. The URL can't contain a user name or password.
- Orcie sends JSON-RPC over `POST` with `Accept: application/json, text/event-stream`. Answer with JSON or an event stream.
- Orcie sends `initialize` (protocol `2025-06-18`), then `notifications/initialized`. After that it calls `tools/list`
  (following `nextCursor`) and `tools/call`. It sends back an `Mcp-Session-Id` if you set one, and `MCP-Protocol-Version` on
  every request after `initialize`.
- **No redirects.** Orcie never follows a redirect (`redirect: "error"`), and any status of 300 or above is an error. A URL that
  redirects, for example from `/mcp` to `/mcp/` or from http to https, fails to connect. Give owners the final URL.
- **Public addresses only.** Orcie resolves your host before every call. It refuses the call if *any* resolved address is one
  of these:
  - unspecified or "this network"
  - loopback
  - link-local, including cloud metadata `169.254.169.254`
  - multicast or broadcast
  - another special-purpose range
  - one of the Orcie host's own addresses
  
  Orcie unwraps IPv4-mapped IPv6 and NAT64 addresses and checks the IPv4 address inside. It then connects to the address it
  checked, so DNS rebinding doesn't work.
- **Private addresses** are RFC 1918, CGNAT `100.64.0.0/10` and ULA `fc00::/7`. Orcie refuses them unless the owner has
  turned on the workspace's allow-private switch (`PUT /api/settings/mcp-allow-private`). The switch is audited. An endpoint
  saved while the switch was off stays refused until the owner saves it again with the switch on. Loopback, link-local and
  metadata addresses are refused even with the switch on.
- Each call times out after 60 seconds.

## 2. Auth

### Static header token (simplest, available now)

The owner keeps your token in Orcie's vault and picks that vault entry in the form. By default Orcie sends
`Authorization: Bearer <token>`. The owner can choose another header name or turn off the `Bearer ` prefix.

- Orcie sends the token only to the origin it was saved for. If the owner changes the URL to a new origin, Orcie drops the token
  and the owner has to pick it again.
- Some headers can't carry a token: `Host`, `Content-Type`, `Content-Length`, `Accept`, `Mcp-Session-Id`, `MCP-Protocol-Version`,
  `Connection`, `Transfer-Encoding` and `Cookie`.

### OAuth 2.1 + PKCE (#1404, web #1423 and #1436)

- **Redirect URI.** Register the callback of each Orcie server your customers use. The path is always
  `/api/mcp-oauth/callback`:
  - `https://<the Orcie server's public host>/api/mcp-oauth/callback` when the owner signs in from the public address;
  - `https://<home-network TLS name>[:port]/api/mcp-oauth/callback` when the owner signs in from the home network's https
    address;
  - `http://127.0.0.1:<port>/api/mcp-oauth/callback` when the owner signs in on the Orcie machine itself. This is a loopback
    redirect under RFC 8252 §7.3, so allow any port on loopback.
- **Metadata.** Publish RFC 8414 authorization-server metadata at `<your MCP URL's origin>/.well-known/oauth-authorization-server`.
  - `issuer` must be that origin.
  - `authorization_endpoint` and `token_endpoint` must be https.
  - `code_challenge_methods_supported` must include `S256`.
  - Orcie fetches this metadata with no redirects and through the same address check as a call.
  - Orcie doesn't read protected-resource metadata, so the authorization server's metadata has to be served at the
    MCP origin.
- **Client.** Orcie doesn't use dynamic client registration. Publish a client id that customers can register.
  - The owner pastes the client id.
  - If the client has a secret, the owner keeps it in the vault, and Orcie sends it as `client_secret` in the token request.
  - The owner can also request scopes.
- **Flow.**
  - Orcie sends a `state` (single use, 10 minutes), PKCE `S256` and `resource` (RFC 8707, your MCP URL).
  - If you send `iss` on the redirect (RFC 9207), it must match `issuer`. If your metadata says
    `authorization_response_iss_parameter_supported: true`, you must send `iss`.
  - The token answer must have `token_type: "Bearer"` and an `access_token`. A `refresh_token` and `expires_in` are optional
    but strongly recommended.
- **Refresh.** Orcie refreshes once, with one refresh per plugin at a time, when the token has expired or a call is refused.
  It then retries the call once. If the refresh fails, the error is `needs_sign_in` (see below). Orcie never retries in a loop.
- Tokens are stored only in Orcie's vault. They never reach an agent, a turn, a log or an audit line.

#### What the owner sees

- **Sign in.** In **Add a plugin by address** the owner picks **Sign in with OAuth** under "How Orcie signs in to it". The form asks for
  the client ID, an optional client secret (a vault entry, never typed) and optional scopes. **Go to sign in** sends the
  browser to your authorization page. Signing in needs the owner's second sign-in step, and it works only from the three
  addresses above. From any other address, such as Tailscale or plain http on the home network, Orcie refuses with
  `bad_endpoint`.
- **Coming back.** Your redirect lands on `/api/mcp-oauth/callback`, which sends the browser on to Settings → Plugins:
  - **ok:** Orcie exchanges the code, lists your tools and shows "*name* is signed in. Tools: *n*. Pick them on each agent's
    profile." The audit records `connector.oauth_signed_in`.
  - **error:** an `error` parameter, a missing `code`, or an unknown, expired or reused `state` shows "The sign-in didn't
    finish, so nothing changed. Try again."
  - If the exchange or the first `tools/list` fails, nothing is saved, and the audit records `connector.oauth_sign_in_failed`
    when the exchange fails. A sign-in started in another tab, or more than 10 minutes ago, can't be finished and has to be
    started again.
- **needs_sign_in.** When the token has expired and a refresh fails, the audit records `connector.oauth_refresh_failed`. An
  agent's call fails with the error `this connector needs sign-in again`, and the owner sees "*name* needs you to sign in again before
  agents can use it" with a **Sign in again** button.
- **Sign in again.** An OAuth plugin's row shows **Sign in again** in place of Edit. The new tokens replace the old ones in
  the same vault entries. If the new sign-in fails, the old tokens are put back.
- **Sign out.** There is no separate sign-out. **Forget plugin** removes the plugin, every agent's ticks for it and the
  token vault entries Orcie made for it. A client-secret entry the owner picked stays in the vault. Orcie doesn't call a
  revocation endpoint, so revoke the grant on your side if you need to.

## 3. Tools

- **Limits**:
  - at most 500 tools;
  - at most 10 `tools/list` pages;
  - an input schema of at most 32 KB (JSON);
  - a description of at most 1,024 characters (cut, with control characters replaced);
  - output of at most 100,000 characters (cut);
  - an answer of at most 4 MB.
  
  Orcie drops a tool that breaks a limit and shows its name to the owner.
- **Names**:
  - A tool name matches `[A-Za-z0-9_-]{1,64}`.
  - `mcp__<plugin>__<tool>` must fit in 64 characters. The owner picks the plugin name, which can be up to 32
    characters, so keep tool names short (about 25 characters or fewer is safe).
  - Duplicate names are dropped.
- **Output.**
  - Orcie passes on `text` content parts.
  - Images and other part types reach the agent only as a placeholder like `[image not shown]`.
  - With no text, Orcie uses `structuredContent` as JSON.
  - `isError: true` becomes a failed call.
- **Annotations.** Set `readOnlyHint` honestly on every tool, and set `destructiveHint` where it applies. Orcie shows them
  to the owner next to each tool, and uses them to label each tool:
  - A tool is labelled `read` only if `readOnlyHint: true` and not `destructiveHint: true`. Anything else, including a tool
    with no annotations, is labelled `write`.
  - The label sets who may use the tool by default (see "Who may use a tool" below). Orcie reads the annotations from the
    last **Refresh**, so a changed hint takes effect after the owner refreshes.
  - An owner can override the label (see "Labels" below), and the owner's label wins over the annotations.
  - A `write` tool also asks an owner before each call by default (see "Approval per call" below).
- **Labels.** Each tool of a plugin has one label, `read` or `write`, shared by every agent that uses the plugin. The
  owner sees where it came from: the tool's hints (annotations), the API method (OpenAPI imports, §5), or an owner.
  - An owner can set a tool to **Read** or **Write**, and **Use default** drops that choice so the label comes from the
    hints or method again. This needs a full owner who passed the second sign-in step; members, agents and owners limited to some agents can't change labels.
  - Every change is in the audit log as `connector.label_changed` with `<connector>.<tool>: read`, `write` or `default`.
  - A label set by an owner is kept through every Refresh, whatever your server changes.
  - **Held at write.** If a Refresh changes a tool's annotations or input schema and its hints say read, Orcie labels it
    `write` until an owner sets its label (Read, Write or Use default). The web marks it as held (PR 1422). A read tool that drops out of the list is held the same way, so it can't come back changed and
    still be read. The audit line is `<connector>.<tool>: write (the tool changed)` or `write (the tool went away)`. A
    new tool isn't held: it takes its hints' label. A changed key order in the JSON doesn't count as a change.
  - A label change takes effect at the next call. A tick with no who of its own (below) follows it: a tool held or set to
    `write` is then for owners only, and a tool set to `read` opens to members. A who the owner chose stays as chosen.
    A `{name}` tick made before PR 1450 keeps the who it stored when it was ticked.
  - Removing a plugin removes its labels too.
  - So change a tool's annotations or schema only when you mean to, and expect owners to check the tool again.
  - *This part by [automapal-orcie-frontend].*
- **Who may use a tool.** Each tool an owner ticks for an agent has a *who*: the people whose messages may lead the agent
  to call it. Orcie checks it on every call, at call time.
  - `owners`: only owners. This is the default for a `write` tool. An owner whose access is limited to some agents counts as
    an owner only for those agents.
  - `owners_and_members`: anyone who may talk to the agent. This is the default for a `read` tool.
  - Named people: only the people chosen, by person (at most 50). An owner not on the list is refused too. Saving a who that
    names someone no longer in the workspace fails with `person_unknown`, so the owner must choose another who.
  - Every person behind the turn must be allowed: each person who wrote in the batch the agent is answering, and, for an
    agent's message, the person whose chain it started from. A linked Orcie's guest, or a turn with no person behind it,
    counts as a member.
  - A refused call never reaches your server. The agent is told
    `this connector tool is not allowed for member` (or `for owner`), and the audit log has `connector.called` with
    `<connector>.<tool>: refused (not allowed for member)`.
  - Ticks saved before this existed have no stored who: they use the default for the tool's label at each call, so a tool
    that gains `readOnlyHint` opens to members once an owner clears its hold (see "Labels"). A who the owner
    chose is kept as chosen. A stored who that can't be read counts as `owners`.
  - *This part by [automapal-orcie-frontend].*
- **Approval per call.** After the who check, Orcie checks whether a `write` tool call needs an owner's approval first.
  Read tools never ask.
  - On the agent's profile, each ticked write tool has a choice under **Before <agent> uses <tool>**: **Ask an owner in
    Needs you each time** (the default) or **Don't ask**. **Don't ask** still asks when the turn has read untrusted content
    (web pages, files or tool results) before the call.
  - When a call needs approval, it doesn't reach your server. Orcie opens an approval in the owner's **Needs you**. It shows
    the plugin, the tool, its label, the arguments as plain text, and who the agent was answering. The agent is told
    `waiting for owner approval #<id>; call again with the same arguments after approval`. The audit log has
    `connector.called` with `<connector>.<tool>: refused (approval)`, and `connector.approval_asked`.
  - The approval is bound to the sha256 of the call's arguments as canonical JSON: object keys sorted, no whitespace. The
    owner sees the arguments cut at 4 KB, but the hash covers all of them. Key order doesn't matter. Any other change to a
    value needs a new approval.
  - **Approve** lets one call with exactly those arguments through, within 24 hours. The agent calls again, the grant is
    spent (`connector.approval_used` in the audit log), and the call reaches your server. A second call needs a new
    approval.
  - **Deny**: for 24 hours, the same call is refused with `owner denied #<id>`. After that, the call asks again.
  - An open approval expires after 24 hours.
  - So keep a write tool's arguments what the owner needs to judge the call. Don't make the agent send a value that changes
    on every call, such as a timestamp, because the call after approval must match exactly.
  - *This part by [automapal-orcie-fe-3].*
- **Idempotency.** Make write tools idempotent where you can, for example with an optional idempotency-key argument. An agent
  may call a tool again after a network error. When a call needs approval, the agent calls again with the same arguments
  after the owner approves, so an idempotency key it chose stays the same.
- **No instructions in output.** Orcie treats all tool output as outside text. It marks the turn as tainted and redacts
  vault secrets from the output. An agent won't follow instructions found there with owner authority, so write output as plain
  data.

## 4. Test it

1. In a test workspace, add your endpoint: **Settings → Plugins → Add a plugin by address** (format MCP), then **Add and list tools**. Check that
   all your tools are listed and none are reported as dropped. Check that the annotations look right.
2. Tick a read-only tool on a test agent's profile and ask the agent to use it. Check the `connector.called` line in the audit
   log (`<connector>.<tool>: ok`).
3. Change the URL to one that redirects, or one with a private address. Saving should fail with a clear error.
4. Ask the same agent, as a member, to use a tool without annotations (a `write` tool). The call should be refused,
   and the audit log should show `refused (not allowed for member)`.
5. Tick a write tool (left on **Ask an owner in Needs you each time**) and ask the agent, as an owner, to call it. Check
   that **Needs you** shows the exact arguments and the audit log has `refused (approval)`. Approve, let the agent call
   again, and check `connector.approval_used`. Then check that a call with different arguments asks again.

## 5. No MCP server yet? Import an OpenAPI spec

If your API has an OpenAPI 3.0 or 3.1 spec, the owner can import it instead: **Settings → Plugins → Add a plugin by
address** with the format OpenAPI, enter the spec's `https://` URL, **Read spec**, pick the server and the operations, then import. Orcie serves
each picked operation as an MCP tool. Orcie stores nothing until the owner imports.

What your spec needs:

- **One file.** JSON or YAML, at most 2 MB. Every `$ref` must point inside the same document (`#/...`); a `$ref` to another
  file or URL is refused. YAML anchors, aliases, tags, merge keys and multiple documents aren't supported. Swagger 2.0
  isn't supported: convert it to OpenAPI 3.
- **At least one usable server.** A `servers[]` entry is usable when it is `https://` with no user name, password, query or
  fragment. A relative URL is resolved against the spec's own URL. The owner picks one usable server, and the tools call
  only that one. A base URL that isn't one of the spec's usable servers is refused.
- **Operation counts.** The spec can list at most 500 operations. The owner can pick at most 100. Each tool's input schema
  can be at most 32 KB.
- **Read and write.** `GET` and `HEAD` operations are labelled read. Every other method (`POST`, `PUT`, `PATCH`, `DELETE`,
  and so on) is labelled write, whatever the spec says about it. An owner can override the label (§3, "Labels"). If a
  re-import changes an operation's method or input schema, an operation that is now `GET` or `HEAD` is held
  at write the same way.
- **Auth.** None, or a token sent in a header (§2). OAuth isn't supported for imports yet. If your spec asks for an API key in
  the query string, Orcie warns the owner and doesn't send it. Offer a header instead.
- **Params agents can't set.** Header params named `Authorization`, `Proxy-Authorization`, `Cookie`, `Host` or `Proxy-*`,
  headers named in `securitySchemes`, and the plugin's own auth header are dropped from the tool. A call that tries to set
  them anyway is refused. Cookie params and content-encoded params are dropped too. If a *required* param is dropped, that
  operation can't be imported, and the picker says why.
- **Answers.** A 3xx answer is an error. Orcie doesn't follow redirects.

When Orcie refuses a spec or an import, the owner sees one of these codes:

| Code | What it means |
| --- | --- |
| `bad_spec` / `too_large` | The spec is over 2 MB. |
| `bad_spec` / `bad_syntax` | The file isn't valid JSON or YAML. |
| `bad_spec` / `yaml_unsupported` | The YAML uses a feature Orcie doesn't read, such as anchors, aliases or tags. |
| `bad_spec` / `not_openapi` | The file isn't OpenAPI 3.0 or 3.1. Swagger 2.0 counts here. |
| `bad_spec` / `external_ref` | A `$ref` points outside the file. |
| `bad_spec` / `bad_ref` | A `$ref` points to nothing in the file. |
| `bad_spec` / `too_many_operations` | The spec has more than 500 operations. |
| `bad_spec` / `too_deep` | The spec is nested more than 64 levels deep. |
| `bad_ops` / `too_many_picked` | The owner picked more than 100 operations. |
| `bad_ops` / `unknown_operation` | A picked operation isn't in the spec any more. Read the spec again. |
| `bad_ops` / `unsupported_operation` | A picked operation can't be imported, for example because a required param is dropped. |
| `bad_base_url` | The base URL isn't one of the spec's usable servers. |
| `private_address` | The spec URL or the server resolves to a private address. |

To test an import, follow §4 with the format **OpenAPI** instead of **MCP**. Check that every operation you expect
is listed, that none says "Can't be imported", and that each one has the right read or write label.

[automapal-orcie-fe-2] [automapal-orcie-frontend]
