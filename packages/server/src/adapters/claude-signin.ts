// D59 step 2: Claude sign-in from the page. `claude setup-token` runs in a short-lived, locked-down container (docker-runtime
// `claudeSignIn`); this relays only the authorize link out and the owner's code in, then reads the token the tool prints.
//
// Measured on Claude Code 2.1.337: with no terminal the tool prints nothing and waits, so the container runs it under `script`
// (a pty). It prints the link as one OSC 8 hyperlink (ESC ] 8 ; params ; URL BEL), so the link is never cut by line wraps;
// then it waits for the code, typed and ended with Enter.
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  CLAUDE_SIGNIN_CODE_PATTERN, CLAUDE_SIGNIN_HOST, CLAUDE_SIGNIN_PATH, CLAUDE_SIGNIN_TTL_MS, isClaudeToken,
  type ClaudeSignInStart, type ClaudeSignInStatus,
} from "@orcie/contract";
import type { CredentialStore, SignInProcess } from "../ports.js";

export type ClaudeSignInEvent = "provider.signin_started" | "provider.signed_in" | "provider.signin_failed" | "provider.signin_cancelled" | "provider.signin_expired";

export interface ClaudeSignInOptions {
  credentials: CredentialStore;
  /** Starts the tool in its container (docker-runtime claudeSignIn). Undefined: this install can't (no Docker). */
  launch?: () => Promise<SignInProcess>;
  /** Audit, with the provider id only. */
  onEvent?(kind: ClaudeSignInEvent): void;
  /** After a token is saved: the provider check, so agents waiting on `provider_signed_out` go on (as the pasted token). */
  afterSignIn?(): Promise<void>;
  now?(): number;
  /** Only for tests. */
  ttlMs?: number; linkWaitMs?: number; tokenWaitMs?: number;
}

/** The most the tool's output is kept in memory; past it the flow fails. */
const OUTPUT_MAX = 256 * 1024;

/** The tool's link, only from an OSC 8 hyperlink, and only https://claude.ai/oauth/authorize with nothing else in the authority. */
export function authorizeUrlIn(out: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  for (const m of out.matchAll(/\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]{1,4000})(?:\x07|\x1b\\)/g)) {
    const raw = m[1]!;
    if (!/^[\x21-\x7e]+$/.test(raw)) continue;
    let u: URL; try { u = new URL(raw); } catch { continue; }
    if (u.protocol === "https:" && u.hostname === CLAUDE_SIGNIN_HOST && u.port === "" && u.username === "" && u.password === "" && u.pathname === CLAUDE_SIGNIN_PATH && u.hash === "" && u.search.length > 1) return u.href;
  }
  return undefined;
}

/** Terminal escape sequences out (CSI, OSC, and two-character ones), so a token drawn with cursor moves reads as one word. */
// eslint-disable-next-line no-control-regex
export const stripTerminal = (s: string) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, "");

/** The one token the tool printed: exactly one distinct match of the strict pattern after the escapes are out; else undefined. */
export function tokenIn(out: string): string | undefined {
  const found = new Set([...stripTerminal(out).matchAll(/sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}/g)].map((m) => m[0]));
  if (found.size !== 1) return undefined;
  const t = [...found][0]!;
  return isClaudeToken(t) ? t : undefined;
}

type StartRefusal = "signin_in_progress" | "signin_failed" | "sign_in_not_here";
type CodeRefusal = "code_invalid" | "code_already_sent" | "code_rejected" | "not_found";

/**
 * The server's Claude sign-ins. One at a time, owned by the session that started it (another gets 404), and ended after
 * CLAUDE_SIGNIN_TTL_MS whatever happens: then its container is removed. The token is read from the tool, saved, and never
 * leaves the server; nothing the tool prints is passed on except the checked link.
 */
export function createClaudeSignIns(o: ClaudeSignInOptions) {
  const now = o.now ?? Date.now;
  const ttl = o.ttlMs ?? CLAUDE_SIGNIN_TTL_MS;
  type Flow = { id: string; session: string; status: ClaudeSignInStatus; expires: number; codeSent: boolean; exited: boolean; proc: SignInProcess; out: string; timer: NodeJS.Timeout; onOut: Set<() => void> };
  let current: Flow | undefined;
  let starting = false;
  const sameId = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
  const mine = (id: string, session: string) => (current && sameId(current.id, id) && sameId(current.session, session) ? current : undefined);
  const busy = () => starting || (current !== undefined && current.status === "waiting");

  /** Ends the flow once: its container goes, whatever the reason. */
  const end = (f: Flow, s: Exclude<ClaudeSignInStatus, "waiting">, event: ClaudeSignInEvent) => {
    if (f.status !== "waiting") return;
    f.status = s;
    clearTimeout(f.timer);
    void f.proc.remove().catch(() => undefined);
    o.onEvent?.(event);
  };
  /** Waits until `test` holds on the output, the tool exits, or `ms` pass. */
  const waitFor = <T>(f: Flow, test: () => T | undefined, ms: number) => new Promise<T | undefined>((resolve) => {
    const check = () => { const v = test(); if (v !== undefined) { done(); resolve(v); return true; } if (f.status !== "waiting" || f.exited) { done(); resolve(undefined); return true; } return false; };
    const listener = () => { check(); };
    const t = setTimeout(() => { done(); resolve(test()); }, ms);
    const done = () => { clearTimeout(t); f.onOut.delete(listener); };
    if (!check()) f.onOut.add(listener);
  });

  async function start(session: string): Promise<{ ok: true; value: ClaudeSignInStart } | { ok: false; code: StartRefusal }> {
    if (!o.launch) return { ok: false, code: "sign_in_not_here" };
    if (busy()) return { ok: false, code: "signin_in_progress" };
    starting = true;
    let proc: SignInProcess;
    try { proc = await o.launch(); } catch { starting = false; o.onEvent?.("provider.signin_failed"); return { ok: false, code: "signin_failed" }; }
    const f: Flow = { id: randomBytes(24).toString("base64url"), session, status: "waiting", expires: now() + ttl, codeSent: false, exited: false, proc, out: "", onOut: new Set(),
      timer: setTimeout(() => end(f, "expired", "provider.signin_expired"), ttl) };
    f.timer.unref?.();
    current = f;
    starting = false;
    o.onEvent?.("provider.signin_started");
    proc.onData((d) => {
      if (f.status !== "waiting") return;
      f.out += d.toString("utf8");
      if (f.out.length > OUTPUT_MAX) { end(f, "failed", "provider.signin_failed"); }
      for (const l of [...f.onOut]) l();
    });
    proc.onExit(() => {
      f.exited = true;
      for (const l of [...f.onOut]) l();
      // Gone before the owner sent a code: nothing more can come. After a code, `code` decides once it has read the output.
      if (!f.codeSent) end(f, "failed", "provider.signin_failed");
    });
    const url = await waitFor(f, () => authorizeUrlIn(f.out), o.linkWaitMs ?? 30_000);
    if (!url) { end(f, "failed", "provider.signin_failed"); return { ok: false, code: "signin_failed" }; }
    return { ok: true, value: { id: f.id, authorizeUrl: url, expiresAt: new Date(f.expires).toISOString() } };
  }

  /** The owner's code, once: typed into the tool, then the token read from what it prints next. */
  async function code(id: string, session: string, raw: unknown): Promise<{ ok: true } | { ok: false; code: CodeRefusal }> {
    const f = mine(id, session);
    if (!f) return { ok: false, code: "not_found" };
    if (f.codeSent) return { ok: false, code: "code_already_sent" };
    if (f.status !== "waiting") return { ok: false, code: "not_found" };
    if (typeof raw !== "string" || !CLAUDE_SIGNIN_CODE_PATTERN.test(raw)) return { ok: false, code: "code_invalid" };
    f.codeSent = true;
    // Only what comes after the code counts: a token can't be planted in the output before the owner sent anything.
    const from = f.out.length;
    f.proc.write(`${raw}\r`);
    const token = await waitFor(f, () => tokenIn(f.out.slice(from)), o.tokenWaitMs ?? 60_000);
    if (!token || f.status !== "waiting") { end(f, "failed", "provider.signin_failed"); return { ok: false, code: "code_rejected" }; }
    o.credentials.put("provider", "claude", token);
    end(f, "done", "provider.signed_in");
    try { await o.afterSignIn?.(); } catch { console.error("provider check after sign-in failed: claude"); }
    return { ok: true };
  }

  return {
    start,
    code,
    /** The flow's status for the session that started it; undefined (404) for any other id or session. */
    status(id: string, session: string): ClaudeSignInStatus | undefined { return mine(id, session)?.status; },
    /** Cancels the session's own flow and removes its container; false (404) for any other id or session. */
    cancel(id: string, session: string): boolean {
      const f = mine(id, session); if (!f) return false;
      end(f, "failed", "provider.signin_cancelled");
      if (current === f) current = undefined;
      return true;
    },
    /** Cancels this session's own waiting flow, without its id (a reloaded page); false (404) if it has none. */
    cancelMine(session: string): boolean {
      const f = current;
      if (!f || !sameId(f.session, session) || f.status !== "waiting") return false;
      end(f, "failed", "provider.signin_cancelled");
      current = undefined;
      return true;
    },
    /** Server shutdown: the container goes. */
    close() { if (current) end(current, "failed", "provider.signin_cancelled"); },
  };
}
export type ClaudeSignIns = ReturnType<typeof createClaudeSignIns>;
