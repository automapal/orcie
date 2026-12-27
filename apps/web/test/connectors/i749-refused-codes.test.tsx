// #749 [automapal-orcie-fe-2]: the Connectors "can't use" line shows each MCP_SERVER_REFUSED_CODES code in the page's own
// words, in en and zh-CN, and falls back to the server's `refused` text when the code is missing or not in the contract.
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { MCP_SERVER_REFUSED_CODES } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const SERVER_TEXT = "server's own English text";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = (name: string, extra: object) => ({ name, transport: "stdio", command: "npx", envNames: [], headerNames: [], source: { kind: "user" }, refused: SERVER_TEXT, ...extra });

async function renderWith(servers: object[]) {
  const api = new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [] });
    if (u.includes("mcp")) return json({ servers, connectors: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
  return (await screen.findAllByTestId("connector")).map((r) => within(r).getByTestId("connector-refused").textContent);
}

const locales = [["en", en], ["zh-CN", zh]] as const;
type Words = Record<string, unknown>;

describe.each(locales)("#749 refused codes: %s", (locale, words) => {
  const w = words as unknown as Words;
  const say = (key: string) => String(w[key]);
  const cantUse = (reason: string) => say("connectors.cantUse").replace("{reason}", reason);

  it("every contract code has its own words and shows them, never the server's text", async () => {
    act(() => setLocale(locale));
    for (const code of MCP_SERVER_REFUSED_CODES) expect(typeof w[`connectors.refusedCode.${code}`], code).toBe("string");
    const shown = await renderWith(MCP_SERVER_REFUSED_CODES.map((code) => server(`s-${code}`, { refusedCode: code })));
    expect(shown).toEqual(MCP_SERVER_REFUSED_CODES.map((code) => cantUse(say(`connectors.refusedCode.${code}`))));
    for (const s of shown) expect(s).not.toContain(SERVER_TEXT);
  });

  it("an unknown or missing code falls back to the server's refused text", async () => {
    act(() => setLocale(locale));
    const shown = await renderWith([server("unknown", { refusedCode: "not_a_code" }), server("missing", {})]);
    expect(shown).toEqual([cantUse(SERVER_TEXT), cantUse(SERVER_TEXT)]);
  });
});
