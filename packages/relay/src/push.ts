// #2038 §5 (Q150b) [automapal-orcie-fe-3]: the relay's push listener, for the cloud on the same VM only (main.ts binds it to
// 127.0.0.1). The cloud posts `{name, envelope, body (base64url)}` signed with its push key over `orcie-c1-push\n` + the raw body
// (`orcie-cloud-signature`); the relay pins that public key in its config and never fetches it. Answers: `404 {error: "no_tunnel"}`
// at once when the name has no tunnel open, else `200 {result[, code]}` once the instance has answered or the 5 s are up.
import { createServer, type Server } from "node:http";
import type { KeyObject } from "node:crypto";
import { checkName } from "@orcie/contract";
import { LABEL_PUSH, verifyWith } from "./proof.js";
import { PUSH_BODY_MAX, PUSH_ENVELOPE_MAX, type PushOutcome } from "./relay.js";

/** The request body: the envelope, the event body in base64url (4/3 of PUSH_BODY_MAX) and the JSON around them. */
export const PUSH_REQUEST_MAX = PUSH_ENVELOPE_MAX + Math.ceil((PUSH_BODY_MAX * 4) / 3) + 1024;
const B64URL = /^[A-Za-z0-9_-]*$/;

export interface PushListenerOptions {
  /** The cloud's push public key (ORCIE_RELAY_CLOUD_PUSH_KEY). */
  readonly key: KeyObject;
  readonly push: (name: string, envelope: string, body: Buffer) => Promise<PushOutcome>;
  readonly log?: (line: Record<string, unknown>) => void;
}

export function createPushListener(o: PushListenerOptions): Server {
  const log = o.log ?? ((l) => console.log(JSON.stringify({ t: new Date().toISOString(), ...l })));
  return createServer((req, res) => {
    const reply = (status: number, body: Record<string, unknown>) => {
      if (res.headersSent) return;
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    // Any path: the cloud's ORCIE_CLOUD_CHAT_PUSH_URL names it, and the listener serves nothing else.
    if (req.method !== "POST") { req.resume(); return reply(405, { error: "method_not_allowed" }); }
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > PUSH_REQUEST_MAX) { over = true; chunks.length = 0; reply(413, { error: "too_large" }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("error", () => {});
    req.on("end", () => {
      if (over) return;
      const raw = Buffer.concat(chunks);
      if (!verifyWith(o.key, Buffer.concat([Buffer.from(LABEL_PUSH), raw]), req.headers["orcie-cloud-signature"])) {
        log({ ev: "push_refused", why: "bad_signature" });
        return reply(401, { error: "bad_signature" });
      }
      let j: unknown;
      try { j = JSON.parse(raw.toString("utf8")); } catch { return reply(400, { error: "bad_request" }); }
      const { name, envelope, body } = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
      if (typeof name !== "string" || checkName(name) !== "ok" || typeof envelope !== "string" || envelope.length === 0
        || envelope.length > PUSH_ENVELOPE_MAX || typeof body !== "string" || !B64URL.test(body)) return reply(400, { error: "bad_request" });
      const bytes = Buffer.from(body, "base64url");
      if (bytes.length > PUSH_BODY_MAX) return reply(413, { error: "too_large" });
      o.push(name, envelope, bytes).then(
        (r) => (r.result === "no_tunnel" ? reply(404, { error: "no_tunnel" }) : reply(200, r)),
        () => reply(200, { result: "offline" }),
      );
    });
  });
}
