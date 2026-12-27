// #250 a11y pass [automapal-orcie-fe]: ModelSelect, MessageText and Settings → Connectors, for what earlier tests leave open.
// While filtering, the model select is described by the match count. Code and bare links in a message are lang="en" (so a
// zh-CN reader reads commands in English), Chinese code is not, and a link with no words shows its address. In Settings →
// Connectors, a confirm says it is busy through a status mounted with it, and a failed Remove or Forget describes the button
// it came from; focus goes to the note, and back on the button says why. In en and zh-CN.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";
import { MessageText } from "../../src/MessageText";
import { ModelSelect, type ModelOption } from "../../src/ModelSelect";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const models: ModelOption[] = Array.from({ length: 14 }, (_, i) => ({ value: `m-${i}`, label: `Model ${i}` }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conn = { name: "linear", host: "linear.example.com", headers: {}, tools: [{ name: "a", description: "a" }], refreshedAt: "2026-12-22T10:00:00Z" };
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

/** One connector used by Ada; PUT and DELETE wait for `release()`, then answer with `status`. */
function api(status: number) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const a = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), m = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json(agents);
    if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn] });
    if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] });
    if (m === "PUT" || m === "DELETE") { await gate; return json({ error: "boom" }, status); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api: a, release: () => release() };
}
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };

describe.each(["en", "zh-CN"] as const)("#250 in %s", (loc) => {
  it("ModelSelect: while filtering, the select is described by the match count", () => {
    act(() => setLocale(loc));
    render(<ModelSelect testId="ms" value="m-0" options={models} onChange={() => undefined} caption="Model" className="f" />);
    const select = screen.getByTestId("ms");
    expect(select).toHaveAccessibleName("Model");
    expect(select).not.toHaveAttribute("aria-describedby");
    fireEvent.change(screen.getByTestId("ms-filter"), { target: { value: "Model 1" } });
    const count = screen.getByTestId("ms-matches");
    expect(count.textContent).toBeTruthy();
    expect(select).toHaveAccessibleDescription(count.textContent!);
  });

  it("MessageText: code and bare links are English, Chinese code is not, and a link with no words shows its address", () => {
    act(() => setLocale(loc));
    render(<MessageText text={"Run `npm run ci` then see https://example.com/x or [docs](https://example.com/d) and [](https://example.com/e).\n\n```\ngit push\n```\n\n`你好`"} />);
    expect(screen.getByText("npm run ci")).toHaveAttribute("lang", "en");
    expect(screen.getByText("git push")).toHaveAttribute("lang", "en");
    expect(screen.getByText("你好")).not.toHaveAttribute("lang");
    expect(screen.getByRole("link", { name: "https://example.com/x" })).toHaveAttribute("lang", "en");
    expect(screen.getByRole("link", { name: "docs" })).not.toHaveAttribute("lang");
    expect(screen.getByRole("link", { name: "https://example.com/e" })).toHaveAttribute("lang", "en");
  });

  for (const what of ["Remove", "Forget"] as const) {
    it(`Settings → Connectors: ${what} says it is busy, and its failure describes ${what} after focus lands on the note`, async () => {
      act(() => setLocale(loc));
      const { api: a, release } = api(500);
      await a.session();
      render(<ConnectorsSettingsSection api={a} onSignedOut={() => undefined} />);
      const id = what === "Remove" ? "remove" : "forget";
      const yesId = what === "Remove" ? "connectors-settings-confirm-yes" : "connectors-settings-forget-yes";
      press(await screen.findByTestId(`connectors-settings-${id}`));
      const card = await screen.findByTestId(what === "Remove" ? "connectors-settings-confirm" : "connectors-settings-forget-confirm");
      const busy = within(card).getByRole("status");
      expect(busy).toBeEmptyDOMElement();
      press(screen.getByTestId(yesId));
      await waitFor(() => expect(busy).toHaveTextContent(loc === "en" ? "Saving…" : "正在保存…"));
      await act(async () => { release(); });
      const note = await screen.findByTestId("connectors-settings-note");
      expect(note).toHaveAttribute("role", "alert");
      await waitFor(() => expect(document.activeElement).toBe(note));
      const trigger = screen.getByTestId(`connectors-settings-${id}`);
      expect(trigger).toHaveAccessibleDescription(`linear ${note.textContent}`);
    });
  }
});
