// The "hello" plugin from docs/guide/first-plugin.md: a notify channel that writes each notice to the plugin's log.
// Plain Node 20, no dependencies and no build step. [automapal-orcie-be]
const { createInterface } = require("node:readline");

// --- The link to Orcie: JSON-RPC 2.0, one JSON message per line on stdin and stdout. ---
let nextId = 1;
const waiting = new Map(); // our calls to Orcie that wait for an answer
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

/** Calls Orcie and waits for its answer. */
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

/** A refusal Orcie can show: a short code of a-z, 0-9 and _ (never your own text). */
class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}

// --- What this plugin does: the methods Orcie calls. ---
const methods = {
  // 1. Orcie starts us. Answer, then register each port and say we're ready (within 20 s).
  async initialize({ pluginId }) {
    setImmediate(async () => {
      await call("register", { port: "notify", id: "notes", label: "Hello notes" });
      await call("log", { level: "info", text: `${pluginId} is ready` }); // before ready, so it comes before any notice
      await call("ready", {});
    });
    return {};
  },
  // 2. A notice for one person. `personRef` stands for them; Orcie never tells a plugin who they are.
  async "notify.send"({ id, personRef, notice }) {
    if (id !== "notes") throw new Refusal("unknown_port");
    await call("log", { level: "info", text: `hello: ${notice.title} / ${notice.text} (for ${personRef.slice(0, 8)}…)` });
    return { ok: true };
  },
  // 3. Someone left the workspace. Delete anything kept for them (this plugin keeps nothing).
  async "person.forget"() {
    return { ok: true };
  },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() === "") return;
  const msg = JSON.parse(line);
  if (msg.method === undefined) { // an answer to one of our calls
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
    console.error(e); // stderr goes to the plugin's log too
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32000, message: code, data: { code } } });
  }
});
