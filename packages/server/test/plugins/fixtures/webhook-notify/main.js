// The official webhook plugin: a notify channel that POSTs each notice as JSON to a URL the owner sets. [automapal-orcie-be]
// The owner types the URL into the WEBHOOK_URL slot, an owner-set URL slot ("url": true, plugin-host.md §2). The plugin only
// ever writes the placeholder `{{secret:WEBHOOK_URL}}` as the whole fetch URL (§5, §6): it never sees the URL or its host, and
// Orcie checks the filled-in URL against the host the owner approved. Plain Node 20, no dependencies, no build step.
//
// What the receiver gets: POST, content-type application/json, body {"title": "...", "text": "..."}. A 2xx answer is success.
const { createInterface } = require("node:readline");

const PORT_ID = "webhook";
const WEBHOOK = "{{secret:WEBHOOK_URL}}";
/** Far under the host's 1 MB request limit (§5), so a long notice is cut here instead of refused there. */
const MAX_TITLE = 500;
const MAX_TEXT = 20_000;

// --- The link to Orcie: JSON-RPC 2.0, one JSON message per line on stdin and stdout. ---
let nextId = 1;
const waiting = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

/** A refusal Orcie can show: a short code of a-z, 0-9 and _. */
class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
const CODE = /^[a-z0-9_]{1,64}$/;

/** Cut to `max` characters with an ellipsis, never leaving half a surrogate pair. */
function cut(s, max) {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** The JSON body. The title is one line; the text keeps its line breaks. */
function payload(notice) {
  const title = cut(String(notice?.title ?? "").replace(/\s+/g, " ").trim(), MAX_TITLE);
  const text = cut(String(notice?.text ?? "").trim(), MAX_TEXT);
  return { title, text };
}

/** The receiver's answer, as a refusal code. Its body is never passed on: Orcie shows only the code. */
function refusalFor(status) {
  if (status >= 300 && status < 400) return "webhook_redirected"; // not followed (§5): the owner should set the final URL
  if (status === 401 || status === 403) return "webhook_unauthorized";
  if (status === 404 || status === 410) return "webhook_gone";
  if (status === 413) return "webhook_too_large";
  if (status === 429) return "webhook_rate_limited";
  if (status >= 400 && status < 500) return "webhook_rejected";
  if (status >= 500) return "webhook_unavailable";
  return "webhook_failed";
}

async function post(notice) {
  const body = payload(notice);
  if (body.title === "" && body.text === "") throw new Refusal("empty_notice");
  let res;
  try {
    res = await call("fetch", { url: WEBHOOK, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) {
    // Orcie's own refusal (no URL set yet, a host not approved, the minute's limit, a timeout): pass its code through.
    throw new Refusal(e instanceof Refusal && CODE.test(e.code) ? e.code : "fetch_failed");
  }
  if (!res || typeof res.status !== "number") throw new Refusal("fetch_failed");
  if (res.status < 200 || res.status >= 300) throw new Refusal(refusalFor(res.status));
}

const methods = {
  async initialize() {
    setImmediate(async () => {
      await call("register", { port: "notify", id: PORT_ID, label: "Webhook" });
      await call("ready", {});
    });
    return {};
  },
  // Every notice goes to the one URL, whoever it is for: personRef isn't used and isn't sent.
  async "notify.send"({ id, notice }) {
    if (id !== PORT_ID) throw new Refusal("unknown_port");
    await post(notice);
    return { ok: true };
  },
  // Nothing is kept per person.
  async "person.forget"() {
    return { ok: true };
  },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() === "") return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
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
    if (!(e instanceof Refusal)) console.error(e);
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32000, message: code, data: { code } } });
  }
});
