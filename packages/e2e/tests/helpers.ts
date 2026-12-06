import http from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { SessionBody } from "@orcie/contract";

export const PORT = process.env.ORCIE_PORT ?? "8088";
export const CSRF = "x-csrf-token";
/** The one-time secret the server wrote at start (D31); the harness reads the file, a Host header alone is never enough. */
export const serviceToken = (): string =>
  readFileSync(resolve(__dirname, "../../..", process.env.ORCIE_DATA_DIR ?? ".data/e2e", "service-token"), "utf8").trim();
export const ECHO_DM = "dm-echo";

/**
 * Some specs need the machine to provide something (Docker, running containers, a sidecar, a non-loopback interface) and skip
 * without it. Locally that stays a skip. With ORCIE_E2E_STRICT=1 (the CI e2e job) a missing condition is a failed test instead,
 * so a CI runner that loses Docker cannot go quiet and stay green (lead, 2026-12-05). A spec CI cannot serve today is named in
 * ORCIE_E2E_ALLOW_SKIP (comma-separated), so the gap is written down in the workflow rather than invisible.
 * Call at the top level of the spec file, outside any describe that skips.
 */
export function requireEnv(spec: string, missing: boolean, reason: string): void {
  if (process.env.ORCIE_E2E_STRICT !== "1") return;
  const allowed = (process.env.ORCIE_E2E_ALLOW_SKIP ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.includes(spec)) return;
  test(`environment: ${spec} can run on this machine`, () => {
    expect(missing, `${reason}. ORCIE_E2E_STRICT=1 turns this skip into a failure; list "${spec}" in ORCIE_E2E_ALLOW_SKIP only if CI cannot provide it`).toBe(false);
  });
}

/** Fresh owner session through the test-only fake sign-in; returns the session body with its token. */
export async function signInAsOwner(ctx: APIRequestContext): Promise<SessionBody> {
  const login = await ctx.post("/api/test/login", { data: { as: "owner" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  if (!login.ok()) throw new Error(`test login refused: ${login.status()}`);
  const res = await ctx.get("/api/session");
  if (!res.ok()) throw new Error(`session lookup failed: ${res.status()}`);
  return (await res.json()) as SessionBody;
}

export interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * A request sent exactly as written: no URL normalisation (dot segments stay) and any header,
 * including Host, can be set. Used where a client library would tidy the request up.
 */
export function raw(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: Number(PORT), method, path, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on("error", reject);
    req.setTimeout(20_000, () => req.destroy(new Error("timeout"))); // a deadline for a loaded machine, not a speed claim
    if (body) req.write(body);
    req.end();
  });
}

export const isHtml = (r: Raw) => String(r.headers["content-type"] ?? "").toLowerCase().includes("text/html");
export const DENIED = [401, 403, 404];
