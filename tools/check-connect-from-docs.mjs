// The docs-alone connect check (GOAL #1631 gap 14). [automapal-orcie-frontend]
// An agent must be able to connect from docs/ops/external-agents-protocol.md alone. This reads only that page's
// "Connect yourself" list and runs its shell commands, as written, with sh + curl + jq, against a fresh test server.
// The agent side reads nothing else (no source, no contract constants). The harness side does only what the owner would do:
// it hires the external agent, gives its token to the steps, and sends one message.
// It fails when:
//   - the list has no step that calls one of the routes a client needs (me, inbox, claim, working, progress, reply),
//   - a step's command exits non-zero, or the server refuses it (an answer with `error`/`code`),
//   - the steps end without the result the page promises: the inbox named the conversation, the claim id is real, and the
//     owner sees the reply with the reported step, and the claim is done.
// The one thing taken from the run and not the page: step 4's example conversation (`C=c_ops`) is set to the first id
// step 3 printed, as the page says a reader does ("Wait for work", then "Claim one").
// Usage: node tools/check-connect-from-docs.mjs [page.md]. Needs a built server (npm run build). Exit 1 on a gap.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const PAGE = "docs/ops/external-agents-protocol.md";
export const SECTION = "## Connect yourself";
/** The routes the list must call for a client to get through one turn. */
export const NEEDED = ["/me", "/inbox", "/claim", "/working", "/progress", "/reply"];
const SERVER = join(root, "packages/server/dist/adapters/http/server.js");

/** The numbered steps of the "Connect yourself" section: [{ n, text }], continuation lines joined. */
export function connectSteps(md) {
  const start = md.indexOf(`\n${SECTION}\n`);
  if (start < 0) return [];
  const rest = md.slice(start + SECTION.length + 2);
  const end = rest.search(/^## /m);
  const body = end < 0 ? rest : rest.slice(0, end);
  const steps = [];
  for (const line of body.split("\n")) {
    const m = line.match(/^(\d+)\. (.*)$/);
    if (m) steps.push({ n: Number(m[1]), text: m[2] });
    else if (steps.length && /^ {2,}\S/.test(line)) steps.at(-1).text += ` ${line.trim()}`;
  }
  return steps;
}

/** The shell commands of one step: its code spans that run something (not names like `ID` or `POST /link`). */
export function stepCommands(text) {
  const out = [];
  for (const m of text.matchAll(/`([^`]+)`/g)) if (/^(curl|x|echo|[A-Z][A-Z0-9_]*=)[ (=]/.test(m[1]) || /^[A-Z][A-Z0-9_]*=/.test(m[1])) out.push(m[1]);
  return out;
}

/** The /x/v1 routes a command calls. */
const routesOf = (cmd) => [...cmd.matchAll(/\/x\/v1(\/[A-Za-z0-9_/:-]*)/g)].map((m) => m[1]);

/** Gaps in the list itself, before anything runs. */
export function listGaps(steps) {
  if (!steps.length) return [`${PAGE}: no numbered "${SECTION.slice(3)}" list`];
  const called = new Set(steps.flatMap((s) => stepCommands(s.text).flatMap(routesOf)));
  return NEEDED.filter((r) => !called.has(r)).map((r) => `the "${SECTION.slice(3)}" steps never call /x/v1${r}`);
}

/** One sh script that runs the steps in order in one shell (so `x()`, `C`, `CL` and `ID` carry over), each step's output to a file. */
export function stepsScript(steps) {
  const lines = ['T="$ORCIE_CHECK_DIR"'];
  let inbox = 0;
  for (const s of steps) {
    const cmds = stepCommands(s.text);
    if (!cmds.length) continue;
    const run = cmds.map((c) => (inbox ? c.replace(/^C=[A-Za-z0-9_-]+;/, `C=$(head -n 1 "$T/${inbox}.out");`) : c));
    lines.push(`{ ${run.join("\n")}\n} > "$T/${s.n}.out" 2>&1; echo $? > "$T/${s.n}.rc"`);
    if (cmds.some((c) => routesOf(c).includes("/inbox"))) inbox = s.n;
  }
  lines.push('printf "%s" "${C:-}" > "$T/C"; printf "%s" "${ID:-}" > "$T/ID"');
  return lines.join("\n");
}

const jsonLines = (text) => text.split("\n").flatMap((l) => { try { const v = JSON.parse(l); return v && typeof v === "object" ? [v] : []; } catch { return []; } });

function sh(script, env) {
  return new Promise((res, rej) => {
    const c = spawn("sh", ["-c", script], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let err = ""; c.stderr.on("data", (d) => { err += d; });
    const t = setTimeout(() => { c.kill("SIGKILL"); rej(new Error("the steps did not finish in 60 s")); }, 60_000);
    c.on("error", rej);
    c.on("close", (code) => { clearTimeout(t); res({ code, err }); });
  });
}

/** Runs the page's steps against a fresh test server. Resolves to the gaps found (empty: an agent connects from the page alone). */
export async function checkConnect(md, { server = SERVER } = {}) {
  const steps = connectSteps(md);
  const gaps = listGaps(steps);
  if (gaps.length) return gaps;
  for (const tool of ["curl", "jq"]) {
    const r = await sh(`command -v ${tool}`, {});
    if (r.code !== 0) return [`${tool} is missing; the page's steps need it`];
  }
  if (!existsSync(server)) return [`no built server at ${server}; run npm run build first`];
  const { startServer } = await import(pathToFileURL(server).href);
  const dir = mkdtempSync(join(tmpdir(), "orcie-connect-docs-"));
  const srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
  try {
    // The owner's side: sign in, hire the external agent, say something to it.
    const service = readFileSync(join(dir, "data", "service-token"), "utf8").trim();
    const lr = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${service}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (lr.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()).csrfToken;
    const owner = (method, path, body) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const hr = await owner("POST", "/api/agents/external", { name: "docs-alone" });
    if (hr.status !== 201) return [`harness: hiring the external agent answered ${hr.status}`];
    const { agent, token } = await hr.json();
    await owner("POST", `/api/conversations/${agent.dmId}/messages`, { text: "hello from the connect check", clientMessageId: "connect-check-1" });
    await srv.idle();

    // The agent's side: only the page.
    const t = join(dir, "steps");
    await sh(`mkdir -p "${t}"`, {});
    const base = srv.externalUrl.replace(/\/x\/v1$/, "");
    const run = await sh(stepsScript(steps), { ORCIE_URL: base, ORCIE_TOKEN: token, ORCIE_CHECK_DIR: t });
    if (run.code !== 0) gaps.push(`the steps' shell stopped with ${run.code}: ${run.err.trim().slice(0, 300)}`);
    const read = (f) => (existsSync(join(t, f)) ? readFileSync(join(t, f), "utf8") : "");
    for (const s of steps) {
      if (!stepCommands(s.text).length) continue;
      const out = read(`${s.n}.out`), rc = read(`${s.n}.rc`).trim();
      if (rc !== "0") gaps.push(`step ${s.n} exited ${rc || "without running"}: ${out.trim().slice(0, 300)}`);
      for (const v of jsonLines(out)) if ("error" in v || "code" in v) gaps.push(`step ${s.n}: the server refused it: ${JSON.stringify(v).slice(0, 300)}`);
    }
    const byRoute = (r) => steps.find((s) => stepCommands(s.text).some((c) => routesOf(c).includes(r)));
    const me = jsonLines(read(`${byRoute("/me").n}.out`))[0];
    if (me?.agentId !== agent.id) gaps.push(`step ${byRoute("/me").n} did not print the agent's agentId`);
    if (!read(`${byRoute("/inbox").n}.out`).split("\n").includes(agent.dmId)) gaps.push(`step ${byRoute("/inbox").n} did not print the conversation with the new message`);
    const id = read("ID");
    if (!/^[0-9a-f]{32}$/.test(id)) gaps.push(`step ${byRoute("/claim").n} left no claim id in ID (got ${JSON.stringify(id)})`);
    const msgs = (await (await fetch(`${srv.url}/api/conversations/${agent.dmId}/messages`, { headers: { cookie } })).json()).messages ?? [];
    const reply = msgs.filter((m) => m.senderRole === "agent").at(-1);
    if (!reply) gaps.push(`after step ${byRoute("/reply").n} the owner sees no reply`);
    else if (!(reply.steps ?? []).some((x) => x.status === "done")) gaps.push(`the reply shows no step reported by step ${byRoute("/progress").n}`);
    if (/^[0-9a-f]{32}$/.test(id)) {
      const cl = await (await fetch(`${srv.externalUrl}/claims/${id}`, { headers: { authorization: `Bearer ${token}` } })).json();
      if (cl.state !== "done") gaps.push(`the claim is ${cl.state ?? "unknown"} after the steps, not done`);
    }
    return gaps;
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const page = process.argv[2] ?? join(root, PAGE);
  const gaps = await checkConnect(readFileSync(page, "utf8"));
  for (const g of gaps) console.error(`check-connect-from-docs: ${g}`);
  if (gaps.length) process.exit(1);
  console.log(`check-connect-from-docs: an agent connected, claimed, reported a step and replied from ${PAGE} alone`);
  process.exit(0);
}
