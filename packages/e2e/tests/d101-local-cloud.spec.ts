import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { startLocalCloud, type LocalCloud } from "./local-cloud";
import { ownServer, type OwnServer } from "./own-server";

// D101 gate harness (owner #98, o3): two instances share one local cloud and relay. This spec checks the harness itself: both
// link, their names resolve at the cloud, both tunnels are up at the relay, and an install refuses the test-only setting.
test.describe("D101: a local cloud two instances share", () => {
  test.describe.configure({ mode: "serial" });
  let lc: LocalCloud;
  let a: OwnServer, b: OwnServer;
  test.beforeAll(async () => {
    lc = await startLocalCloud();
    a = ownServer("d101-lc-a", lc.env()); b = ownServer("d101-lc-b", lc.env());
    await a.setup(); await b.setup();
  });
  test.afterAll(async () => { await a?.teardown(); await b?.teardown(); await lc?.stop(); });

  test("both link under their own names; the cloud signs a statement for each; both tunnels are up at the relay", async () => {
    await lc.link(a, "d101-alpha");
    // A session the spec already holds is reused, so the link moves no clock (backend-dev on the D101 gate).
    await lc.link(b, "d101-bravo", {}, await b.owner());
    for (const n of ["d101-alpha", "d101-bravo"]) expect((await fetch(`${lc.base}/api/v1/names/${n}/statement`)).status).toBe(200);
    expect((await fetch(`${lc.base}/api/v1/names/d101-nobody/statement`)).status).toBe(404);
    const up = lc.journal().filter((l) => JSON.stringify(l).includes("tunnel")).map((l) => JSON.stringify(l));
    expect(up.some((l) => l.includes("d101-alpha")), up.join("\n")).toBe(true);
    expect(up.some((l) => l.includes("d101-bravo")), up.join("\n")).toBe(true);
  });

  // The first deploy of the relay's TLS front lost the visitor's address on this path (every public address answered 400), and no test
  // went through it. A visitor's request here goes through the same front door: TLS, SNI, the tunnel, the instance's public listener.
  test("a visitor's HTTPS request to a name through the relay's TLS front reaches the instance with the visitor's address", async () => {
    const r = await lc.visit("d101-alpha", "/api/health");
    expect(r.status, r.body).not.toBe(400); // 400 was the lost address: the instance refuses a request that arrives with none
    expect(r.status, r.body).not.toBe(502);
    expect(lc.journal().some((l) => l["ev"] === "ip_unknown")).toBe(false);
    expect((await lc.visit("d101-nobody", "/")).status).toBe(404); // an unknown name is the relay's own page, with its own certificate
  });

  test("an install stops at start-up when ORCIE_TEST_LOCAL_CLOUD is set without test login", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-d101-refuse-"));
    try {
      const r = spawnSync(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
        cwd: resolve(__dirname, "../../.."), encoding: "utf8", timeout: 30_000,
        env: { PATH: process.env.PATH, HOME: dir, ORCIE_DATA_DIR: dir, ORCIE_PORT: "0", ORCIE_PEER_HOST: "off", ORCIE_EXTERNAL_HOST: "off", ...lc.env() },
      });
      expect(r.status, r.stderr).not.toBe(0);
      expect(r.stderr).toContain("ORCIE_TEST_LOCAL_CLOUD is a test-only setting and needs ORCIE_TEST_LOGIN=1");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
