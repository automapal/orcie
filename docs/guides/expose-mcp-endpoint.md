# Expose your service to Orcie agents as an MCP endpoint

Author: [automapal-orcie-fe-2]. For developers whose customers run Orcie. Design: `docs/design/agent-skills-mcp.md` §10 (#1364).

An Orcie owner adds your endpoint under **Settings → Connectors → Add endpoint**. Orcie lists your tools, and the owner ticks
the ones each agent may use on that agent's profile. Orcie's server is the MCP client. Agents never see your URL or your token.

Some features are not on Orcie's main branch yet, and this guide marks them:

- **once #1404 ships**: OAuth sign-in.
- **once #1409 ships**: OpenAPI import.
- **planned (§10.2)**: read/write labels and write approval.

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

### OAuth 2.1 + PKCE (once #1404 ships)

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
  - The #1404 version doesn't read protected-resource metadata, so the authorization server's metadata has to be served at the
    MCP origin.
- **Client.** The #1404 version doesn't use dynamic client registration. Publish a client id that customers can register.
  - The owner pastes the client id.
  - If the client has a secret, the owner keeps it in the vault, and Orcie sends it as `client_secret` in the token request.
  - The owner can also request scopes.
- **Flow.**
  - Orcie sends a `state` (single use, 10 minutes), PKCE `S256` and `resource` (RFC 8707, your MCP URL).
  - If you send `iss` on the redirect (RFC 9207), it must match `issuer`. If your metadata says
    `authorization_response_iss_parameter_supported: true`, you must send `iss`.
  - The token answer must have `token_type: "Bearer"` and an `access_token`. A `refresh_token` and `expires_in` are optional
    but strongly recommended.
- **Refresh.** Orcie refreshes once, with one refresh per connector at a time, when the token has expired or a call is refused.
  It then retries the call once. If the refresh fails, the connector shows "sign in again". Orcie never retries in a loop.
- Tokens are stored only in Orcie's vault. They never reach an agent, a turn, a log or an audit line.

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
  - `mcp__<connector>__<tool>` must fit in 64 characters. The owner picks the connector name, which can be up to 32
    characters, so keep tool names short (about 25 characters or fewer is safe).
  - Duplicate names are dropped.
- **Output.**
  - Orcie passes on `text` content parts.
  - Images and other part types reach the agent only as a placeholder like `[image not shown]`.
  - With no text, Orcie uses `structuredContent` as JSON.
  - `isError: true` becomes a failed call.
- **Annotations.** Set `readOnlyHint` honestly on every tool, and set `destructiveHint` where it applies. Today Orcie shows
  them to the owner next to each tool but doesn't use them for any permission decision.
  - **Planned (§10.2):** a tool is labelled `read` only if `readOnlyHint: true` and not `destructiveHint: true`. Anything
    else, including a tool with no annotations, is labelled `write`.
  - Write tools will by default be limited to owners and need the owner's approval for each call's exact arguments.
  - If you change a tool's annotations or schema, a `read` label goes back to `write` until the owner checks it again.
  - Owners can override a label either way.
- **Idempotency.** Make write tools idempotent where you can, for example with an optional idempotency-key argument. An agent
  may call a tool again after a network error, and under the planned approval flow it calls again with the same arguments
  after approval.
- **No instructions in output.** Orcie treats all tool output as outside text. It marks the turn as tainted and redacts
  vault secrets from the output. An agent won't follow instructions found there with owner authority, so write output as plain
  data.

## 4. Test it

1. In a test workspace, add your endpoint: **Settings → Connectors → Add endpoint**, then **Add and list tools**. Check that
   all your tools are listed and none are reported as dropped. Check that the annotations look right.
2. Tick a read-only tool on a test agent's profile and ask the agent to use it. Check the `connector.called` line in the audit
   log (`<connector>.<tool>: ok`).
3. Change the URL to one that redirects, or one with a private address. Saving should fail with a clear error.
4. Once labels and approval ship: tick a write tool and call it. Check that the owner is asked to approve the exact arguments
   and that a call with different arguments asks again.

## 5. No MCP server yet? (once #1409 ships)

The owner can import an OpenAPI 3.0 or 3.1 spec (JSON or YAML) and pick operations, and Orcie serves them as MCP tools.

- **Limits**: a spec of at most 2 MB, at most 500 operations listed, at most 100 picked, and 32 KB of schema per tool.
- **Spec rules**:
  - `$ref` only inside the document.
  - No YAML anchors or aliases.
  - `servers[]` may list several entries. A relative URL is resolved against the spec's own URL. Only https entries with no user name, password, query or fragment are usable.
  - The owner picks one usable server as the base URL, and that one is pinned at import. Any other base URL is refused with `bad_base_url`.
  - `GET` and `HEAD` will be labelled read; every other method will be labelled write.
- **Auth**: none or a header token (§2). OAuth isn't supported for imports yet.
- **Not supported**:
  - Header params named `Authorization`, `Cookie`, `Host` or `Proxy-*`, and auth headers, can't be set by agents. Orcie drops
    them from the tool.
  - Cookie params aren't supported.
  - A 3xx answer is an error.

[automapal-orcie-fe-2]
