// #388 audit (Q42, "the cloud address before cloud access is on"), the Mac's half: off for a new install and not turned on by
// claiming a name, the tunnel asks the owner's switch on every request, and the switch can't be changed through the cloud.
// The relay's half (the plain 503 page on both carries, never a 429) is packages/relay/test/d388-audit.test.ts; the
// end-to-end run through a real relay is c1-instance.test.ts ("#388" and "#670").
// Author: [automapal-orcie-be]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const server = readFileSync(new URL("../../src/adapters/http/server.ts", import.meta.url), "utf8");

describe("#388 audit: the cloud address before cloud access is on (the Mac)", () => {
  it("(1) a new install is off, and claiming a name (then restarting) doesn't turn it on", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d388-"));
    let s = openSqliteCloud(dir);
    expect(s.cloudAccess()).toBe(false);
    s.setNameState({ active: "ann" }); s.close();
    s = openSqliteCloud(dir);
    expect(s.cloudAccess()).toBe(false);
    s.close();
  });

  it("(2) the tunnel is opened with the owner's switch, read live on each request (not a value copied at connect)", () => {
    const open = server.slice(server.indexOf("const t = openTunnel({", server.indexOf("const c1Connect")));
    expect(open.slice(0, open.indexOf("onState:"))).toMatch(/enabled: \(\) => cloudStore\.cloudAccess\(\)/);
  });

  it("(3) PUT /api/cloud/access refuses anything that came over the public address or Tailscale, before reading the body", () => {
    const arm = server.slice(server.indexOf('case "PUT /api/cloud/access": {'), server.indexOf("const body = await readJson(req);", server.indexOf('case "PUT /api/cloud/access": {')));
    expect(arm).toMatch(/if \(isTs\(req\) \|\| \(isPub\(req\) && !isLanTls\(req\)\)\) \{ req\.resume\(\); return send\(res, 403, \{[^}]*code: "local_only" \}\); \}/);
  });

  it.fails("(4) GAP: instance certificates are off unless ORCIE_INSTANCE_CERTS=1, so the default carry is TLS ended at the relay, the one where the off page turns into the relay's 429 (relay audit (6) and (7))", () => {
    expect(server).not.toMatch(/const certsOn = opts\.instanceCerts \?\? process\.env\["ORCIE_INSTANCE_CERTS"\] === "1";/);
  });
});
