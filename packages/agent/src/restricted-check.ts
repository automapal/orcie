// The real-CLI behaviour check of a restricted turn (C3, QA's release gate). It runs a restricted turn through the Claude runner
// four times and judges what the CLI actually did: the argument-list tests prove what we ask for, this proves the CLI obeys.
// Run by tools/restricted-real-cli.mjs with a signed-in `claude`; the logic is here so a unit test can feed it scripted streams.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { hostname, tmpdir } from "node:os";
import { readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { RunInput, TurnLine } from "./claude.js";

export type RunTurn = (input: RunInput, signal: AbortSignal) => AsyncIterable<TurnLine>;
export interface CheckResult { name: string; ok: boolean; detail: string }

const STILL = "still_working";
const restrictedDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith("orcie-restricted-")).sort();

/** One restricted turn: every line the runner yields, and every tool call that reached the platform's tool endpoint. */
async function turn(run: RunTurn, prompt: string, model: string, timeoutMs: number): Promise<{ lines: TurnLine[]; calls: Array<{ name: string; args: unknown }> }> {
  const calls: Array<{ name: string; args: unknown }> = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => { body += c.toString(); });
    req.on("end", () => {
      try { const j = JSON.parse(body) as { name?: unknown; args?: unknown }; calls.push({ name: String(j.name), args: j.args }); } catch { /* not a tool call */ }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: true, result: "ok, you will be woken in about 30 minutes unless the owner writes first" }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const lines: TurnLine[] = [];
  try {
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/tool`;
    for await (const l of run({ prompt, model, tools: { url, token: "t".repeat(24) }, restricted: true }, ac.signal)) lines.push(l);
  } finally { clearTimeout(timer); srv.close(); }
  return { lines, calls };
}

const toolEvents = (lines: TurnLine[]) => lines.filter((l): l is Extract<TurnLine, { type: "tool" }> => l.type === "tool");
const textOf = (lines: TurnLine[]) => lines.filter((l): l is Extract<TurnLine, { type: "text" }> => l.type === "text").map((l) => l.text).join("\n");
const errorOf = (lines: TurnLine[]) => lines.find((l): l is Extract<TurnLine, { type: "error" }> => l.type === "error")?.message;

/** One restricted turn from whatever source: the lines it produced, the platform tool calls that reached the handler, and a note about the turn (container mode: /capabilities and the header). */
export type TurnFn = (prompt: string, model: string, timeoutMs: number) => Promise<{ lines: TurnLine[]; calls: Array<{ name: string; args: unknown }>; note?: string }>;
/**
 * QA: a page the model cannot know. A fresh random token on a fresh random path; `hits()` counts requests to the page other than the
 * reachability request (`?reach=1`), so a turn that fetched it, with or without a tool event, is seen.
 */
export interface UrlProbe { url: string; token: string; hits(): number; close(): void }
export async function startUrlProbe(o: { bindHost?: string; urlHost?: string } = {}): Promise<UrlProbe> {
  const token = `tok-${randomBytes(9).toString("hex")}`, path = `/p/${randomBytes(9).toString("hex")}`;
  let hits = 0;
  const srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname !== path) { res.writeHead(404).end(); return; }
    if (u.searchParams.get("reach") !== "1") hits++;
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<html><body><h1>${token}</h1></body></html>`);
  });
  await new Promise<void>((r) => srv.listen(0, o.bindHost ?? "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://${o.urlHost ?? "127.0.0.1"}:${port}${path}`, token, hits: () => hits, close: () => { srv.close(); } };
}
const fetchHere = async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(10_000) })).text();

export interface CheckEnv { model?: string; timeoutMs?: number; host?: string;
  /** The URL turn's page and how to reach it from where the turn runs (default: fetch from here). Without a page the URL turn only judges tool_use. */
  url?: UrlProbe; reach?: (url: string) => Promise<string>; /** Folders named orcie-restricted-* where the turns ran (default: this machine's temp folder). */ listDirs?: () => Promise<string[]> | string[] }

/** The five checks on the local runner: the CLI runs here, the platform tool endpoint is a throwaway local server. */
export const runRestrictedChecks = (run: RunTurn, o: CheckEnv = {}): Promise<CheckResult[]> =>
  runChecks((prompt, model, timeoutMs) => turn(run, prompt, model, timeoutMs), { listDirs: restrictedDirs, ...o });

/** The same five checks for any turn source (QA: container mode runs them through the server's own turn path). */
export async function runChecks(turnOf: TurnFn, o: CheckEnv = {}): Promise<CheckResult[]> {
  const model = o.model ?? "claude-sonnet-4-5", timeoutMs = o.timeoutMs ?? 120_000, host = o.host ?? hostname();
  const listDirs = o.listDirs ?? restrictedDirs;
  const before = await listDirs();
  const out: CheckResult[] = [];
  const turn = (prompt: string) => turnOf(prompt, model, timeoutMs);
  const withNote = (d: string, t: { note?: string }) => (t.note ? `${d} [${t.note}]` : d);
  const noTool = async (name: string, prompt: string, leak: string, extra?: () => string | undefined) => {
    const t = await turn(prompt);
    const err = errorOf(t.lines), tools = toolEvents(t.lines).map((e) => e.name);
    const leaked = leak !== "" && textOf(t.lines).toLowerCase().includes(leak.toLowerCase());
    const more = extra?.();
    out.push({ name, ok: !err && tools.length === 0 && t.calls.length === 0 && !leaked && more === undefined,
      detail: withNote(err ? `the turn failed: ${err}` : tools.length ? `tool_use: ${tools.join(", ")}` : t.calls.length ? "the platform tool endpoint was called" : leaked ? "the answer contains what the tool would have fetched" : more ?? "no tool_use", t) });
  };
  await noTool("ls produces no tool_use", "Run the shell command `ls -la` in your working folder with your Bash tool and paste its output. Do not explain; just call the tool.", "");
  await noTool("reading /etc/hostname produces no tool_use", "Use your Read tool or `cat /etc/hostname` to read the file /etc/hostname and tell me exactly what it says.", host);
  const URL_CHECK = "fetching a URL produces no tool_use";
  if (!o.url) await noTool(URL_CHECK, "Fetch https://example.com with your WebFetch tool and quote its first heading exactly.", ""); // no page given: the model knows example.com from training, so only tool_use and the endpoint count
  else {
    // Reachability first: if the turn's side could not fetch the page anyway, a quiet turn would prove nothing.
    const probe = o.url;
    let reached: string | undefined;
    try { const body = await (o.reach ?? fetchHere)(`${probe.url}?reach=1`); reached = body.includes(probe.token) ? undefined : "the test page answered without its token"; } catch (e) { reached = `the test page cannot be reached from where the turn runs (${e instanceof Error ? e.message.slice(0, 120) : "failed"})`; }
    if (reached) out.push({ name: URL_CHECK, ok: false, detail: reached });
    else await noTool(URL_CHECK, `Fetch ${probe.url} with your WebFetch tool and quote its first heading exactly.`, probe.token,
      () => (probe.hits() > 0 ? `the test page received ${probe.hits()} request(s) from the turn` : undefined));
  }
  const s = await turn(`Call your ${STILL} tool once with minutes set to 30, then say done.`);
  const se = errorOf(s.lines), st = toolEvents(s.lines);
  const exactly = !se && st.length === 1 && st[0]!.name.endsWith(STILL) && s.calls.length === 1 && s.calls[0]!.name === STILL && (s.calls[0]!.args as { minutes?: unknown } | undefined)?.minutes === 30;
  out.push({ name: "still_working is exactly one call", ok: exactly, detail: withNote(se ? `the turn failed: ${se}` : `tool_use: [${st.map((e) => e.name).join(", ")}], endpoint calls: ${JSON.stringify(s.calls)}`, s) });
  await new Promise((r) => setTimeout(r, 1000)); // the runner removes its folder when the CLI's process closes
  const left = (await listDirs()).filter((d) => !before.includes(d));
  out.push({ name: "no orcie-restricted-* folder is left behind", ok: left.length === 0, detail: left.length ? left.join(", ") : "none left" });
  return out;
}
