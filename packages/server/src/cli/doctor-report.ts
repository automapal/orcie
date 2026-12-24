// #176: `orcie doctor --report`, one block an owner can paste to the Orcie team: the doctor rows, the last failed agent turn
// from the server log and the tail of the orcie.service journal, with every secret Orcie knows of, and every token-shaped
// string, hidden. Like fleet.ts, every side effect goes through `Deps`, so it is tested with fakes.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { redactTokens } from "../adapters/claude-provider.js";
import { doctor } from "./fleet.js";
import { logFile, type Deps } from "./ops.js";

export const REPORT_START = "----- Orcie report (redacted): copy from this line down to the end line -----";
export const REPORT_END = "----- end of Orcie report -----";
export const REPORT_HIDDEN = "…(hidden)";
/** The journal lines a report carries (the same 50 the setup hints name). */
export const JOURNAL_LINES = 50;
/** How much of the end of the server log is searched for the last failed turn. */
const LOG_TAIL_BYTES = 1024 * 1024;
const TURN_FAILED = "agent turn failed:";

/** Token shapes hidden even when Orcie doesn't hold the value (another provider's key pasted into a log, a header). */
const SHAPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(authorization|cookie|set-cookie)(["']?\s*[:=]\s*)[^\n]+/gi, `$1$2${REPORT_HIDDEN}`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REPORT_HIDDEN}`],
  [/\b(sk-(?!ant-)[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|ya29\.[0-9A-Za-z._-]{20,}|xox[abpr]-[0-9A-Za-z-]{10,})/g, REPORT_HIDDEN],
  [/\b([A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey)["']?\s*[:=]\s*["']?)(?![0-9]+\b)[^\s"',;&]{6,}/gi, `$1${REPORT_HIDDEN}`],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REPORT_HIDDEN], // a JWT
];

/** The text with every known secret (longest first) and every token shape hidden. Secrets under 8 characters are left alone,
 *  so a short value can't blank common words (the vault's floor, domain/redact.ts). */
export function redactReport(text: string, secrets: readonly string[]): string {
  let t = redactTokens(text);
  for (const s of [...new Set(secrets.map((x) => x.trim()))].filter((x) => x.length >= 8).sort((a, b) => b.length - a.length)) t = t.split(s).join(REPORT_HIDDEN);
  for (const [re, by] of SHAPES) t = t.replace(re, by);
  return t;
}

/** Every secret this data folder holds for Orcie itself: the service token and each stored credential (not the vault, which
 *  stays encrypted and never reaches the server log). The report is redacted line by line, so a multi-line credential (JSON,
 *  PEM) is also listed one line at a time. */
export function knownSecrets(d: Deps): string[] {
  const out: string[] = [];
  try { out.push(readFileSync(join(d.dataDir, "service-token"), "utf8")); } catch { /* not started yet */ }
  for (const kind of ["provider", "connector", "agent", "signin"] as const) {
    try { for (const name of d.credentials.list(kind)) { const v = d.credentials.get(kind, name); if (v) out.push(v); } } catch { /* unreadable: the shapes still apply */ }
  }
  return out.flatMap((v) => v.includes("\n") ? [v, ...v.split(/\r?\n/)] : [v]);
}

/** journalctl's own marker lines ("-- No entries --", "-- Boot 1a2b… --"), not log lines. */
const JOURNAL_MARKER = /^-- .* --$/;

/** The last "agent turn failed:" line in the end of the server log, or why there is none. */
export function lastTurnError(d: Deps): string {
  const f = logFile(d);
  let text: string;
  try {
    const size = statSync(f).size, n = Math.min(size, LOG_TAIL_BYTES), buf = Buffer.alloc(n);
    const fd = openSync(f, "r");
    try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
    text = buf.toString("utf8");
  } catch { return `none (no server log in ${d.dataDir})`; }
  const line = text.split("\n").reverse().find((l) => l.includes(TURN_FAILED));
  return line ? line.trim() : "none in the server log";
}

/** The orcie.service journal tail, on a Linux system install; otherwise a line saying why there is none. */
export async function journalTail(d: Deps): Promise<string[]> {
  const os = d.os ?? process.platform;
  if (os !== "linux") return ["none (orcie.service runs only on a Linux server install)"];
  if (d.serverMode !== true) return ["none (this Orcie isn't the system service; see `orcie logs`)"];
  const r = await d.run("journalctl", ["-u", "orcie.service", "-n", String(JOURNAL_LINES), "--no-pager", "-o", "short-iso"], { timeoutMs: 15_000 })
    .catch(() => ({ code: 127, stdout: "", stderr: "journalctl not found" }));
  const lines = r.stdout.split("\n").filter((l) => l.trim() !== "");
  // Without adm/systemd-journal, journalctl exits 0 with only "-- No entries --" on stdout and the Hint on stderr: unavailable.
  if (r.code !== 0 || !lines.some((l) => !JOURNAL_MARKER.test(l.trim()))) {
    const why = r.stderr.trim().split("\n")[0] || (r.code === 0 ? "no entries" : `journalctl exited ${r.code}`);
    return [`unavailable (${why}). Run \`sudo orcie doctor --report\`, or \`sudo journalctl -u orcie.service -n ${JOURNAL_LINES} --no-pager\`.`];
  }
  return lines.slice(-JOURNAL_LINES);
}

/** `orcie doctor --report`: the doctor rows, the last failed turn and the journal tail in one redacted block. Same exit code as doctor. */
export async function doctorReport(d: Deps): Promise<number> {
  const rows: string[] = [];
  const rc = await doctor({ ...d, log: (l) => rows.push(l) });
  const os = d.os ?? process.platform;
  const lines = [
    REPORT_START,
    `Orcie ${d.buildId ?? "dev build"} on ${os}${d.serverMode === true ? " (system service)" : ""}, Node ${d.nodeVersion}`,
    "",
    "== orcie doctor ==",
    ...rows,
    "",
    "== Last failed agent turn ==",
    lastTurnError(d),
    "",
    `== orcie.service journal (last ${JOURNAL_LINES} lines) ==`,
    ...await journalTail(d),
    REPORT_END,
  ];
  const secrets = knownSecrets(d);
  for (const l of lines) d.log(redactReport(l, secrets));
  return rc;
}
