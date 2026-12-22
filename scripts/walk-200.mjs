#!/usr/bin/env node
// #200 / D101 two-instance walk helper. The commander runs it on the Mac with the installed `orcie`; see docs/walks/200-two-instance.md.
// It does the shell-side steps and checks, and pauses at the human ones (Google sign-in, comparing the 6-digit code). No dependencies.
//   node scripts/walk-200.mjs up    [A B]   set up both stacks, sign in locally, print the pages
//   node scripts/walk-200.mjs link  [A B]   after both are Connected + named in the browser: invite A -> B, wait, accept on B, show the code
//   node scripts/walk-200.mjs check [A B]   peers on both sides + the room/agent answer reminder; prints the result lines to post
//   node scripts/walk-200.mjs down  [A B]   reset B then A (releases the cloud names), verify the main Orcie is untouched
// A and B default to walka200 and walkb200 (new names each rerun: invites are limited to 5/day). ORCIE=<path> overrides the binary.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

const [cmd = "", a = "walka200", b = "walkb200"] = process.argv.slice(2);
const ORCIE = process.env.ORCIE ?? "orcie";
const lines = [];
const say = (s) => { console.log(s); };
const result = (step, ok, what) => { const l = `step ${step} ${ok ? "pass" : "fail"}: ${what}`; lines.push(l); say(l); return ok; };
const orcie = (...args) => execFileSync(ORCIE, args, { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
const ask = async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); const r = await rl.question(q); rl.close(); return r; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOf = (stack) => { const m = /http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(orcie("status", `--stack=${stack}`)); return m ? Number(m[1]) : undefined; };

// One session per stack: `orcie signin` prints a one-time local link; following it sets the cookie.
async function session(stack) {
  const port = portOf(stack);
  if (!port) throw new Error(`${stack}: no port in \`orcie status\`; is it running?`);
  const link = /https?:\/\/\S*local-signin\?token=\S+/.exec(orcie("signin", `--stack=${stack}`))?.[0];
  if (!link) throw new Error(`${stack}: \`orcie signin\` printed no link`);
  const r = await fetch(link.replace(/^https?:\/\/[^/]+/, `http://localhost:${port}`), { redirect: "manual" });
  const cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw new Error(`${stack}: the sign-in link gave no cookie (status ${r.status})`);
  const base = `http://localhost:${port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  return { stack, port, base, call };
}
const until = async (what, fn, ms = 90_000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return undefined; await sleep(2000); } };

if (cmd === "up") {
  for (const s of [a, b]) { say(`== orcie setup --stack=${s}`); say(orcie("setup", `--stack=${s}`)); }
  const [pa, pb] = [portOf(a), portOf(b)];
  result(1, !!pa && !!pb && pa !== pb && pa !== 8088 && pb !== 8088, `${a} on ${pa}, ${b} on ${pb}`);
  say(`\nNext (you): open http://localhost:${pa} and http://localhost:${pb} in two browser profiles.\nSettings -> Automapal cloud: Connect (Google, one account each), then Claim name ${a} / ${b}.\nThen: node scripts/walk-200.mjs link ${a} ${b}`);
} else if (cmd === "link") {
  const [A, B] = [await session(a), await session(b)];
  for (const [S, n] of [[A, a], [B, b]]) {
    const c = await S.call("GET", "/api/cloud");
    const ok = c.status === 200 && c.json?.registered === true;
    result(2, ok, `${n}: registered=${c.json?.registered} instanceId=${c.json?.instanceId ?? "-"} (status ${c.status})`);
    if (!ok) { say("Connect it in the browser first (Settings -> Automapal cloud), claim the name, then rerun."); process.exit(1); }
  }
  const inv = await A.call("POST", "/api/peers/invites", { name: b });
  if (!result(3, inv.status === 201, `${a} invites ${b}: ${inv.status} ${inv.json?.code ?? inv.json?.invite?.state ?? ""}`)) { say(inv.text); process.exit(1); }
  const incoming = await until(`${b} sees the invite`, async () => (await B.call("GET", "/api/peers/invites")).json?.invites?.find((i) => i.direction === "in" && i.name === a));
  if (!result(3, !!incoming, `${b} sees the invite from ${a} within 90s`)) process.exit(1);
  // The code only shows while the invite is in state "code"; Accept moves B to "confirming" and drops it. So compare first, then accept.
  const codes = await until("codes", async () => {
    const ca = (await A.call("GET", "/api/peers/invites")).json?.invites?.find((i) => i.name === b && i.code)?.code;
    const cb = (await B.call("GET", "/api/peers/invites")).json?.invites?.find((i) => i.name === a && i.code)?.code;
    return ca && cb ? { ca, cb } : undefined;
  });
  if (!codes) { result(4, false, "no code on both sides within 90s"); process.exit(1); }
  const same = codes.ca.replace(/\s/g, "") === codes.cb.replace(/\s/g, "");
  result(4, same, `codes A=${codes.ca} B=${codes.cb} ${same ? "match" : "DIFFER: do not accept"}`);
  if (!same) process.exit(1);
  say(`\n(you) Compare ${codes.ca} with the digits on both pages. They must be identical.`);
  if ((await ask(`Press Enter to Accept on ${b} (or type n to stop): `)).trim().toLowerCase() === "n") process.exit(1);
  const acc = await B.call("POST", `/api/peers/invites/${incoming.id}/accept`, {});
  result(4, acc.status < 300, `${b} accept: ${acc.status}`);
  say(`Then: node scripts/walk-200.mjs check ${a} ${b}`);
} else if (cmd === "check") {
  const [A, B] = [await session(a), await session(b)];
  // The peer name is the one the other owner typed, not necessarily the cloud name: wait for any active peer and print it.
  for (const S of [A, B]) {
    const p = await until("peer", async () => (await S.call("GET", "/api/peers")).json?.peers?.find((x) => x.state === "active"), 60_000);
    result(4, !!p, `${S.stack} lists an active peer: ${p ? `name=${p.name} state=${p.state}` : "not linked"}`);
  }
  say(`\nStep 5 is in the browser (room "walk200": A adds agA, invites ${b}; B accepts and adds agB; post on both sides).`);
  say("Record which side each answer came from, then run `down`. Post these lines plus the step 5 and 6 results:");
  say(lines.join("\n"));
} else if (cmd === "down") {
  say("Reset releases the cloud name first. Answer each confirm prompt.");
  let ok = true;
  for (const s of [b, a]) { try { execFileSync(ORCIE, ["reset", `--stack=${s}`], { stdio: "inherit" }); } catch { ok = false; result(6, false, `reset ${s} failed`); } }
  let st = ""; try { st = orcie("status", `--stack=${a}`); } catch (e) { st = String(e.stdout ?? e.message); }
  result(6, ok && !/running/i.test(st.replace(/not running/gi, "")), `${a} after reset: ${st.trim().split("\n")[0]}`);
  let main = 0; try { main = (await fetch("http://localhost:8088/api/health")).status; } catch { /* down */ }
  result(6, main === 200, `main Orcie /api/health on 8088: ${main || "unreachable"}`);
  say(`\nAlso (you): https://${a}.user.orcie.automapal.com should no longer answer as an Orcie.`);
} else {
  console.error("usage: node scripts/walk-200.mjs up|link|check|down [A B]"); process.exit(2);
}
