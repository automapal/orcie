#!/usr/bin/env node
// Checks the VM's systemd units (deploy/vm/*.service, lead's ruling 2026-12-05; docs/ops/cloud-vm.md): each runs as its own
// user, sandboxed, writes only its own data folder, and only the relay holds a capability (CAP_NET_BIND_SERVICE, for 443).
// Exits 1 naming every missing or wrong line. Run by local CI; `node tools/check-vm-units.mjs [dir]` (dir for its test).
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "deploy", "vm");
const UNITS = {
  "orcie-cloud.service": { user: "orcie-cloud", data: "/var/lib/orcie-cloud", caps: "" },
  "orcie-relay.service": { user: "orcie-relay", data: "/var/lib/orcie-relay", caps: "CAP_NET_BIND_SERVICE" },
};
const SANDBOX = { NoNewPrivileges: "true", ProtectSystem: "strict", ProtectHome: "true", PrivateTmp: "true" };

/** [Service] keys of a unit file; a key set twice keeps every value (systemd adds them up for most keys). */
function service(text) {
  const out = new Map();
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const s = /^\[(.+)\]$/.exec(line);
    if (s) { section = s[1]; continue; }
    if (section !== "Service") continue;
    const m = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    out.set(m[1], [...(out.get(m[1]) ?? []), m[2].trim()]);
  }
  return out;
}

const problems = [];
const users = new Set();
for (const [file, want] of Object.entries(UNITS)) {
  let text;
  try { text = readFileSync(join(dir, file), "utf8"); } catch { problems.push(`${file}: missing`); continue; }
  const s = service(text);
  const one = (k) => { const v = s.get(k); return v && v.length === 1 ? v[0] : undefined; };
  const bad = (m) => problems.push(`${file}: ${m}`);
  if (one("User") !== want.user) bad(`User= must be exactly ${want.user}`);
  if (users.has(one("User"))) bad("shares its user with another unit");
  users.add(one("User"));
  if (one("Group") !== want.user) bad(`Group= must be exactly ${want.user} (neither user in the other's group)`);
  for (const [k, v] of Object.entries(SANDBOX)) if (one(k) !== v) bad(`${k}=${v} is missing`);
  if (one("ReadWritePaths") !== want.data) bad(`ReadWritePaths= must be only ${want.data}`);
  if (one("CapabilityBoundingSet") !== want.caps) bad(`CapabilityBoundingSet= must be ${want.caps ? `exactly ${want.caps}` : "empty"}`);
  if ((one("AmbientCapabilities") ?? "") !== want.caps) bad(`AmbientCapabilities= must be ${want.caps ? `exactly ${want.caps}` : "empty or absent"}`);
  for (const k of ["PermissionsStartOnly", "PrivilegeEscalation"]) if (s.has(k)) bad(`${k} is not allowed`);
  if (/^\s*ExecStart\s*=\s*[+!]/m.test(text)) bad("ExecStart with + or ! runs with full privileges");
}
if (problems.length) { for (const p of problems) console.error(`check-vm-units: ${p}`); process.exit(1); }
console.log("check-vm-units: both units run as their own user, sandboxed; only the relay binds 443");
