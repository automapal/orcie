import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32Decode, codeAt } from "../src/domain/totp.js";

/** Signs in as the owner; with `enroll`, sets up 2FA and returns the session that passed it (the browser routes need one). */
export async function ownerSession(url: string, dir: string, enroll: boolean): Promise<{ cookie: string; csrf: string }> {
  const l = await fetch(`${url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  let cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  let csrf = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  if (enroll) {
    const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
    const e = await (await fetch(`${url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
    const conf = await fetch(`${url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
    if (conf.status !== 200) throw new Error(`2fa confirm: ${conf.status}`);
    cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
    csrf = (await (await fetch(`${url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  }
  return { cookie, csrf };
}
export const keyPath = () => join(mkdtempSync(join(tmpdir(), "orcie-key-")), "automapal-orcie", "server.key");
