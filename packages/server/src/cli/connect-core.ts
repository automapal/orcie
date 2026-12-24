// D143 (D86's terminal side): `orcie connect` links this server to the owner's Automapal account. The code is typed at the cloud's /link on
// a phone or laptop (never in a link); the token comes back to the server, and approving on that page, after comparing the key prefix
// printed here, is the confirmation: no second question here (owner, 2026-12-18: "why ask this???"). The line printed after the link
// names the account and the way back (`orcie disconnect`). Two-step is offered first (the cloud address is on the internet). The logic lives here with its I/O passed in so a test can drive it; connect.ts is the script.
import { qrText } from "./twofa-enroll-core.js";

export interface ConnectIo {
  /** POST to the local server with the service token. */
  post(path: string, body?: unknown): Promise<{ status: number; json: unknown }>;
  /** A line typed at the terminal; undefined when stdin is closed. */
  ask(question: string): Promise<string | undefined>;
  log(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Whether stdin and stdout are a real terminal. Without one nothing is asked: --name is needed, and two-step is skipped. */
  tty: boolean;
  /** The QR as terminal text (default: qrText); a test passes one that records what it was asked to encode. */
  qr?(text: string): string;
  /** `orcie 2fa enroll`, inline: its exit code. */
  enroll(): Promise<number>;
}
/** fromSetup (#180): `setup --server` runs this and prints the one `sudo orcie connect` hint itself, after the link: no retry clause here. */
export interface ConnectOpts { readonly name?: string; readonly fromSetup?: boolean }

/** #180: the retry clauses of the lines below ("Run `orcie connect` again", "; run … again", "Check the network and run … again"). */
export const RETRY = /(?:[.;])? ?(?:[Cc]heck the network and |[Ww]ait a minute and )?[Rr]un `orcie connect` again(?: and pick another)?(?=[.;])/g;

/** Anything the cloud or a token supplied, as the terminal may show it: ANSI sequences and control characters removed. */
export const plain = (v: unknown): string => String(v ?? "").replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").slice(0, 200);

const WHY: Record<string, string> = {
  token_invalid: "The sign-in could not be checked, so nothing was linked.",
  token_stale: "That sign-in was too old, so nothing was linked. Run `orcie connect` again.",
  email_unverified: "That email address isn't verified, so nothing was linked.",
  email_unavailable: "Email accounts aren't set up on this Orcie, so nothing was linked. Sign in with Google instead.",
  owner_linked_elsewhere: "This Orcie already belongs to another account, so nothing was linked.",
  request_expired: "The code ran out (10 minutes). Run `orcie connect` again.",
  name_taken: "That name was taken first. Run `orcie connect` again and pick another.",
  google_account_is_member: "That account is already a member here, so it can't become the owner.",
  google_account_disabled: "That account is blocked here, so it can't become the owner.",
  refused: "The cloud refused the request. Run `orcie connect` again.",
};
const POLL_MS = 5000, LIFE_MS = 10 * 60_000 + 15_000;
/** #1189: how long the first call keeps trying through a 401 or no answer, and how often. */
export const SETTLE_MS = 20_000, SETTLE_STEP_MS = 1000;

/**
 * #1189: `orcie wait` checks only /api/health, which needs no token. Right after `setup --server` starts the unit, the server that
 * answers can still be the first-run one on its way out, or one that restarts under the watchdog and writes a new service-token
 * (new at every start). The token is read again for every call (connect.ts), so a 401 or no answer here is retried for a short while
 * before it is reported. A token that is really wrong still ends in the same "refused" line, only SETTLE_MS later.
 */
async function firstCall(io: ConnectIo): Promise<{ status: number; json: unknown }> {
  const until = io.now() + SETTLE_MS;
  for (;;) {
    let r: { status: number; json: unknown } | undefined, err: unknown;
    try { r = await io.post("/api/2fa/local-status"); } catch (e) { err = e; }
    if (r && r.status !== 401) return r;
    if (io.now() >= until) { if (r) return r; throw err; }
    await io.sleep(SETTLE_STEP_MS);
  }
}

/** Returns the process exit code. */
export async function runConnect(raw: ConnectIo, opts: ConnectOpts = {}): Promise<number> {
  const io: ConnectIo = opts.fromSetup ? { ...raw, log: (l) => raw.log(l.replace(RETRY, "")) } : raw;
  // Two-step first: the cloud address is on the internet, so it never serves an owner who has only a cloud account.
  const st = await firstCall(io);
  if (st.status !== 200) { io.log(`The server refused (${st.status}). Is it running, and is it the one for this data folder?`); return 1; }
  let skippedTwoStep = false;
  if ((st.json as { enrolled?: boolean } | undefined)?.enrolled !== true) {
    // Optional (owner decision #142): offered, never forced. Only a typed y starts it.
    const yn = ((await io.ask("Set up two-step sign-in now? It asks for a code from your phone as well. [y/N] ")) ?? "").trim().toLowerCase();
    if (yn === "y" || yn === "yes") {
      if ((await io.enroll()) !== 0) { io.log("\nTwo-step sign-in was not set up. Nothing is linked yet; run `orcie connect` again."); return 1; }
      io.log("");
    } else { skippedTwoStep = true; io.log("Skipped: the cloud address will sign you in with your account alone. Passwords and admin actions (export, host agents, relaxed mode) need two-step sign-in. Turn two-step on later in Settings or with `sudo orcie 2fa enroll`.\n"); }
  }
  let name = opts.name;
  let started: { userCode: string; linkUrl: string; keyPrefix: string } | undefined;
  for (let tries = 0; tries < 3 && !started; tries++) {
    if (name === undefined) {
      name = ((await io.ask("Pick a name for this Orcie (3 to 32 characters: a-z, 0-9 and inner -): ")) ?? "").trim().toLowerCase();
      if (name === "") { io.log("No name given. Nothing was changed."); return 1; }
    }
    // Before the 10-minute code is spent: is the name free? An answer we can't get (cloud down, an older server) just goes on:
    // approval at the cloud re-checks, and that is the real guard.
    const nc = await io.post("/api/cloud/device/name-check", { name }).catch(() => ({ status: 0, json: undefined as unknown }));
    const ncs = nc.status === 200 ? plain((nc.json as Record<string, unknown> | undefined)?.["status"]) : "";
    if (ncs === "taken" || ncs === "held" || ncs === "reserved" || ncs === "invalid") {
      io.log(ncs === "held" ? `${plain(name)} is being held; pick another.` : ncs === "taken" ? `${plain(name)} is taken; pick another.` : ncs === "reserved" ? "That name is reserved. Pick another." : "Names are 3 to 32 characters: a-z, 0-9 and inner -. Pick another.");
      name = undefined;
      continue;
    }
    const r = await io.post("/api/cloud/device/start", { name });
    const j = r.json as Record<string, unknown> | undefined;
    if (r.status === 200 && typeof j?.["userCode"] === "string" && typeof j["linkUrl"] === "string") { started = { userCode: plain(j["userCode"]), linkUrl: plain(j["linkUrl"]), keyPrefix: plain(j["keyPrefix"]) }; break; }
    const code = plain(j?.["code"] ?? j?.["error"]);
    if (r.status === 409 && code === "already_registered") { io.log("This Orcie is already linked to the cloud. Disconnect it first (Settings, or `sudo orcie disconnect`), then run this again."); return 1; }
    if (r.status === 400) { io.log(code === "name_reserved" ? "That name is reserved. Pick another." : "Names are 3 to 32 characters: a-z, 0-9 and inner -. Pick another."); name = opts.name !== undefined ? undefined : undefined; if (opts.name !== undefined) return 1; continue; }
    io.log(r.status === 502 ? "The cloud can't be reached. Check the network and run `orcie connect` again; this Orcie works on your home network meanwhile." : r.status === 429 ? "Too many tries; wait a minute and run `orcie connect` again." : `Could not start the link (${r.status}${code ? `: ${code}` : ""}).`);
    return 1;
  }
  if (!started) { io.log("No usable name. Nothing was changed."); return 1; }
  io.log(`Open ${started.linkUrl} on your phone or laptop, sign in (Google or an email address), and type this code there:\n`);
  io.log(`    ${started.userCode}\n`);
  io.log((io.qr ?? qrText)(started.linkUrl));
  io.log(`\nThe code works for 10 minutes. The page shows this Orcie's key starting ${started.keyPrefix}; compare it, and only go on if you just ran this command yourself.`);
  io.log("Waiting for you to approve it there...");
  const until = io.now() + LIFE_MS;
  for (;;) {
    if (io.now() > until) { await io.post("/api/cloud/device/cancel"); io.log("The code ran out. Nothing was linked. Run `orcie connect` again."); return 1; }
    const p = await io.post("/api/cloud/device/poll");
    const pj = p.json as { state?: string; email?: unknown; name?: unknown; code?: unknown } | undefined;
    if (p.status !== 200) { io.log(`The server stopped answering (${p.status}). Nothing was linked.`); return 1; }
    if (pj?.state === "failed") { io.log(WHY[plain(pj.code)] ?? `Not linked (${plain(pj.code)}).`); return 1; }
    if (pj?.state === "none" || pj?.state === "done") { io.log("No link is in progress."); return 1; }
    if (pj?.state === "confirm") {
      // The owner approved on the page after comparing the key prefix: that is the confirmation, so it binds now (D86 (3), D143 (3)).
      const who = plain(pj.email), as = plain(pj.name);
      const c = await io.post("/api/cloud/device/confirm", skippedTwoStep ? { twoStep: "skip" } : undefined);
      const cj = c.json as { state?: string; code?: unknown } | undefined;
      if (c.status !== 200 || cj?.state !== "done") { io.log(WHY[plain(cj?.code)] ?? `Not linked (${c.status}).`); return 1; }
      io.log(`\nLinked to ${who} as owner of "${as}". Wrong account? Run sudo orcie disconnect.`);
      io.log("Sign in at its cloud address with the same account.");
      return 0;
    }
    await io.sleep(POLL_MS);
  }
}
