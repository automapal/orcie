// #750 [automapal-orcie-fe]: a connector's tool descriptions are no longer cut to one line (a long one shows two lines and
// More/Less), and "Tools: n" is set apart from when it was refreshed, on the agent's page and in Settings, in en and zh-CN.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../src/i18n";
import { Api } from "../src/api";
import { ConnectorsSection, TOOL_DESC_LONG } from "../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const LONG = `Search issues by title, label, assignee or state across every team you can see, newest first. ${"Also matches comments. ".repeat(4)}`;
const conn = { name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } },
  tools: [{ name: "search", description: LONG }, { name: "get", description: "Gets one issue." }], refreshedAt: new Date(Date.now() - 5 * 60_000).toISOString() };

function fakeApi(handler: (url: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] });
    return handler(u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
afterEach(() => { act(() => setLocale("en")); });

const TEXT = {
  en: { more: "More", less: "Less", tools: /^Tools: 2 · \S/ },
  "zh-CN": { more: "展开", less: "收起", tools: /^工具：2 个 · \S/ },
} as const;

describe("#750 connector nits", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    it(`agent page: descriptions wrap, a long one has More/Less, and the count is apart from the time (${locale})`, async () => {
      expect(LONG.length).toBeGreaterThan(TOOL_DESC_LONG);
      act(() => setLocale(locale));
      const api = fakeApi(() => json({ servers: [server], connectors: [conn], picked: [] }));
      await api.session();
      render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
      const [long, short] = await screen.findAllByTestId("connector-tool");
      expect(within(long!).getByTestId("connector-tool-desc").textContent).toBe(LONG);
      expect(within(long!).getByTestId("connector-tool-desc").className).toContain("clamp");
      expect(within(short!).getByTestId("connector-tool-desc").className).not.toContain("clamp");
      expect(within(short!).queryByTestId("connector-tool-desc-toggle")).toBeNull();
      expect(document.querySelector(".skill-desc")).toBeNull(); // no one-line ellipsis left

      const toggle = within(long!).getByTestId("connector-tool-desc-toggle");
      expect(toggle.textContent).toBe(TEXT[locale].more);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(toggle);
      expect(toggle.textContent).toBe(TEXT[locale].less);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(within(long!).getByTestId("connector-tool-desc").className).not.toContain("clamp");
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      expect(screen.getByTestId("connector-refreshed").textContent).toMatch(TEXT[locale].tools);
    });

    it(`Settings: the count is apart from the time (${locale})`, async () => {
      act(() => setLocale(locale));
      const api = fakeApi((u) => u === "/api/agents" ? json({ agents: [] }) : u === "/api/local/mcp" ? json({ servers: [], connectors: [conn] }) : undefined);
      await api.session();
      render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
      const [row] = await screen.findAllByTestId("connectors-settings-row");
      await waitFor(() => expect(row!.querySelector(".admin-sub")!.textContent).toMatch(/· (Tools: 2|工具：2 个) · \S/));
    });
  }
});
