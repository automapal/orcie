// The example sign-in plugin (docs/design/d1632-signin-plugins.md §6): a template for a plugin that lets people sign in to Orcie
// with an outside identity provider. It names no vendor: it speaks a plain authorization-code flow to a made-up provider at
// https://idp.example.test. Copy it and change `authorizeUrl` and `exchange` for your provider. Plain Node 20, no dependencies.
// [automapal-orcie-be-4]
const { createInterface } = require("node:readline");

const IDP = "https://idp.example.test";
// Only so the tests can point the plugin at a local stand-in provider. Orcie never sets it.
const TOKEN_URL = process.env.EXAMPLE_IDP_TOKEN_URL || `${IDP}/token`;

// --- The link to Orcie: JSON-RPC 2.0, one JSON message per line on stdin and stdout. ---
let nextId = 1;
const waiting = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); send({ id, method, params }); });
}

/** A refusal: a short code of a-z, 0-9 and _. It goes to the plugin's log; Orcie's audit records `plugin_error`, never your text. */
class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Where the browser goes to sign in. Orcie made `state` and `redirect`; pass both through unchanged. */
const authorizeUrl = ({ state, redirect }) => `${IDP}/authorize?${new URLSearchParams({ response_type: "code", client_id: "orcie", redirect_uri: redirect, state })}`;

/** Turns the provider's one-time code into who signed in. The provider answers {sub, tenant?, email?, name?, groups?}. */
async function exchange(code) {
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code }) });
  if (!r.ok) throw new Refusal("provider_refused");
  const u = await r.json();
  if (typeof u.sub !== "string" || u.sub === "") throw new Refusal("bad_identity");
  // Orcie finds the person by (source, tenant, sub) only. Send what the provider knows; never a role.
  return {
    sub: u.sub,
    ...(typeof u.tenant === "string" ? { tenant: u.tenant } : {}),
    ...(typeof u.email === "string" ? { email: u.email } : {}),
    ...(typeof u.name === "string" ? { name: u.name } : {}),
    ...(Array.isArray(u.groups) ? { groups: u.groups.filter((g) => typeof g === "string") } : {}),
  };
}

const methods = {
  // 1. Orcie starts us. Answer, then register the sign-in entry and say we're ready (within 20 s).
  async initialize() {
    setImmediate(async () => {
      await call("register", { port: "signin", id: "main", label: "Example sign-in" });
      await call("ready", {});
    });
    return {};
  },
  // 2. Someone pressed "Example sign-in". Orcie checks the URL is https and its host is in `net`.
  async "signin.begin"({ id, state, redirect }) {
    if (id !== "main") throw new Refusal("unknown_port");
    return { url: authorizeUrl({ state, redirect }) };
  },
  // 3. The provider sent the browser back. Orcie already checked `state`; `query` is the callback's query string.
  async "signin.complete"({ id, query }) {
    if (id !== "main") throw new Refusal("unknown_port");
    const q = new URLSearchParams(query);
    if (q.get("error")) throw new Refusal("provider_refused");
    const code = q.get("code");
    if (!code) throw new Refusal("no_code");
    return exchange(code);
  },
  // Orcie linked the sub to a person, or the owner removed the link. This plugin keeps nothing, so there is nothing to do.
  async "signin.linked"() {},
  async "signin.unlinked"() {},
  async "person.forget"() { return { ok: true }; },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() === "") return;
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) w?.reject(new Refusal(msg.error.data?.code ?? msg.error.message));
    else w?.resolve(msg.result);
    return;
  }
  const method = methods[msg.method];
  try {
    if (!method) throw new Refusal("unknown_method");
    const result = await method(msg.params ?? {});
    if (msg.id !== undefined) send({ id: msg.id, result });
  } catch (e) {
    const code = e instanceof Refusal ? e.code : "error";
    console.error(e);
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32000, message: code, data: { code } } });
  }
});
