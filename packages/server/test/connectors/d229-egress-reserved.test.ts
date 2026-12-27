// #229 egress follow-up: connectors refuse 198.18.0.0/15 and 192.0.0.0/24 too. Author: automapal-orcie-be-3.
import { describe, expect, it } from "vitest";
import { createHttpsConnector, resolvePublic } from "../../src/adapters/https-connector.js";
import { checkLocalAddress, isReservedIp } from "../../src/adapters/local-address.js";

const dns = (m: Record<string, string[]>) => async (h: string) => { const r = m[h]; if (!r) throw new Error("ENOTFOUND"); return r; };
const PUBLIC = "93.184.216.34";
const RESERVED = ["198.18.0.1", "198.19.255.255", "192.0.0.8", "192.0.0.170", "::ffff:198.18.0.1", "::ffff:c000:8", "64:ff9b::c612:1", "2002:c612:1::"];
const EDGES_OK = ["198.17.255.255", "198.20.0.0", "192.0.1.0", "191.255.255.255", "192.0.2.1", PUBLIC, "2001:4860::8888"];

describe("#229 reserved ranges [automapal-orcie-be-3]", () => {
  it("isReservedIp matches 198.18.0.0/15 and 192.0.0.0/24 in any spelling, and nothing next to them", () => {
    for (const ip of RESERVED) expect(isReservedIp(ip), ip).toBe(true);
    for (const ip of EDGES_OK) expect(isReservedIp(ip), ip).toBe(false);
  });

  it("a connector whose name resolves to a reserved address (alone or mixed) sends nothing, on every call", async () => {
    let sent = 0; let answer: string[] = [];
    const c = createHttpsConnector({ service: "S", url: "https://agent.example.com/v1", host: "agent.example.com", credential: () => "k",
      resolve: async () => answer, send: async () => { sent++; return { status: 200, body: JSON.stringify({ reply: "hi", session: "s" }) }; } });
    for (const ip of RESERVED) for (const a of [[ip], [PUBLIC, ip]]) {
      answer = a;
      await expect(c.turn({ messages: [], memory: "" }), ip).rejects.toMatchObject({ code: "egress_refused" });
    }
    expect(sent).toBe(0);
    answer = ["198.20.0.1"]; // next to 198.18.0.0/15: allowed, and re-resolved per call
    await expect(c.turn({ messages: [], memory: "" })).resolves.toMatchObject({ reply: "hi" });
    expect(sent).toBe(1);
  });

  it("the https connector refuses reserved answers and literals", async () => {
    for (const ip of RESERVED) {
      await expect(resolvePublic("svc.example.com", dns({ "svc.example.com": [ip] })), ip).rejects.toMatchObject({ code: "egress_refused" });
    }
    await expect(resolvePublic("198.18.0.1", dns({}))).rejects.toMatchObject({ code: "egress_refused" });
    await expect(resolvePublic("svc.example.com", dns({ "svc.example.com": [PUBLIC] }))).resolves.toBe(PUBLIC);
  });

  it("local LLM endpoints are unchanged: the reserved check is connector-only", async () => {
    expect((await checkLocalAddress("https://198.18.0.1:8080", dns({}))).ok).toBe(true);
  });
});
