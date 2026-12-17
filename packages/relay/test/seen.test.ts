// D135: the relay's report of open tunnels. Author: automapal-backend-dev-2.
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSeenReporter, seenMessage, SEEN_MAX_IDS } from "../src/index.js";

const key = generateKeyPairSync("ed25519");
const mk = (ids: string[], answer = 204) => {
  const sent: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const f = (async (url: string, init: { body: string; headers: Record<string, string> }) => { sent.push({ url, body: init.body, headers: init.headers }); return { status: answer, body: null }; }) as unknown as typeof fetch;
  return { sent, report: createSeenReporter({ cloud: "https://cloud.test/", key: key.privateKey, ids: () => ids, fetch: f, nowMs: () => 1_800_000_000_000 }) };
};

describe("D135 seen reporter", () => {
  it("posts ids only, signed over the issue time and the body hash", async () => {
    const { sent, report } = mk(["a", "b", "a"]);
    expect(await report()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://cloud.test/api/v1/relay/seen");
    expect(JSON.parse(sent[0]!.body)).toEqual({ ids: ["a", "b"] });
    const h = sent[0]!.headers, sha = createHash("sha256").update(sent[0]!.body).digest("hex");
    expect(verify(null, seenMessage(Number(h["orcie-relay-iat"]), sha), key.publicKey, Buffer.from(h["orcie-relay-signature"]!, "base64url"))).toBe(true);
    expect(verify(null, seenMessage(Number(h["orcie-relay-iat"]), sha.replace(/^./, "0")), key.publicKey, Buffer.from(h["orcie-relay-signature"]!, "base64url"))).toBe(false);
  });
  it("splits a long list, sends nothing for none, and a refusal or a failure is counted not thrown", async () => {
    const many = Array.from({ length: SEEN_MAX_IDS + 1 }, (_, i) => `i${i}`);
    const a = mk(many); expect(await a.report()).toBe(2); expect(a.sent.map((s) => (JSON.parse(s.body) as { ids: string[] }).ids.length)).toEqual([SEEN_MAX_IDS, 1]);
    const b = mk([]); expect(await b.report()).toBe(0); expect(b.sent).toHaveLength(0);
    const c = mk(["a"], 401); expect(await c.report()).toBe(0);
  });
});
