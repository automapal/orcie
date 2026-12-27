// [automapal-orcie-fe-3] #350 a11y pass on Settings → Skills and the trust mark, in en and zh-CN. Skills: Try again stays on
// the page while it loads (aria-disabled, focus stays, a second press does nothing), one status that is there from the first
// render says Loading, the alert is the error alone and describes Try again, and each list is named by its heading. Trust
// mark: once the note shows, it is the mark's description and the hover title is gone, so the explanation is read once.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { SkillsSettingsSection } from "../../src/SkillsSettingsSection";
import { TrustMark } from "../../src/TrustMark";

afterEach(() => act(() => setLocale("en")));

const T = {
  en: { loading: "Loading…", failed: "Couldn't read your skills and MCP servers.", skills: "Claude Code skills", mcp: "MCP servers" },
  "zh-CN": { loading: "正在加载…", failed: "没能读取你的技能和 MCP 服务器。", skills: "Claude Code 技能", mcp: "MCP 服务器" },
} as const;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const named = (el: HTMLElement, attr: string) => (el.getAttribute(attr) ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id}?`).join(" ");
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

/** An Api whose /api/agents answers in turn from `answers` (each waits on its gate, if any); the rest have one skill and one server. */
function fakeApi(answers: (() => Promise<Response>)[]) {
  let n = 0;
  return new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") { const a = answers[Math.min(n++, answers.length - 1)]!; return a(); }
    if (u.startsWith("/api/local/skills")) return json({ skills: [{ name: "review", source: { kind: "user" }, description: "", files: 1, bytes: 10 }], picked: [], folders: [] });
    if (u === "/api/local/mcp") return json({ servers: [{ name: "linear", transport: "http", host: "x.example.com", envNames: [], headerNames: [], source: { kind: "user" } }], connectors: [] });
    if (u.startsWith("/api/local/mcp")) return json({ servers: [], connectors: [], picked: [] });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
const gate = () => { let open!: () => void; const p = new Promise<void>((y) => { open = y; }); return { p, open }; };
const fail = async () => json({ error: "boom" }, 500);
const ok = async () => json(agents);
async function mount(api: Api) { await api.session(); return render(<SkillsSettingsSection api={api} onSignedOut={() => undefined} />); }

describe.each(["en", "zh-CN"] as const)("Settings → Skills (%s)", (loc) => {
  it("one status is there from the first render and says Loading while the page loads, then nothing", async () => {
    act(() => setLocale(loc));
    const g = gate();
    await mount(fakeApi([async () => { await g.p; return ok(); }]));
    const status = screen.getByTestId("skills-settings-status");
    expect(status).toHaveAttribute("role", "status");
    await waitFor(() => expect(status).toHaveTextContent(T[loc].loading));
    expect(screen.getByTestId("skills-settings-loading")).not.toHaveAttribute("role"); // one live region, not two
    g.open();
    await screen.findByTestId("skills-settings-list");
    expect(screen.getByTestId("skills-settings-status")).toBe(status);
    expect(status).toHaveTextContent("");
  });

  it("Try again stays while it loads: aria-disabled, never disabled, focus stays, a second press does nothing", async () => {
    act(() => setLocale(loc));
    const g = gate();
    let calls = 0;
    await mount(fakeApi([fail, async () => { calls++; await g.p; return ok(); }]));
    const retry = await screen.findByTestId("skills-settings-retry");
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(retry).not.toHaveAttribute("disabled");
    expect(retry).toBeInTheDocument();
    expect(retry).toHaveFocus();
    expect(screen.getByTestId("skills-settings-status")).toHaveTextContent(T[loc].loading);
    fireEvent.click(retry);
    await waitFor(() => expect(calls).toBe(1));
    g.open();
    await screen.findByTestId("skills-settings-list");
    await waitFor(() => expect(screen.getByTestId("skills-settings-heading")).toHaveFocus());
    expect(calls).toBe(1);
  });

  it("the alert is the error alone, describes Try again, and is a new alert when Try again fails again", async () => {
    act(() => setLocale(loc));
    await mount(fakeApi([fail]));
    const retry = await screen.findByTestId("skills-settings-retry");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(T[loc].failed);
    expect(alert).not.toContainElement(retry);
    expect(named(retry, "aria-describedby")).toBe(T[loc].failed);
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole("alert")).not.toBe(alert));
    expect(screen.getByTestId("skills-settings-retry")).toBe(retry);
    expect(retry).toHaveFocus();
    expect(retry).not.toHaveAttribute("aria-disabled");
    expect(screen.getByTestId("skills-settings-status")).toHaveTextContent("");
  });

  it("each list is named by its heading", async () => {
    act(() => setLocale(loc));
    await mount(fakeApi([ok]));
    expect(named(await screen.findByTestId("skills-settings-list"), "aria-labelledby")).toBe(T[loc].skills);
    expect(named(screen.getByTestId("skills-settings-mcp-list"), "aria-labelledby")).toBe(T[loc].mcp);
    expect(screen.getByRole("list", { name: T[loc].skills })).toBe(screen.getByTestId("skills-settings-list"));
  });
});

describe.each(["en", "zh-CN"] as const)("TrustMark (%s)", (loc) => {
  it("once the note shows it is the mark's description and the hover title is gone; hidden again, the title is back", () => {
    act(() => setLocale(loc));
    const note = loc === "en" ? "Check it before you act on it." : "按它行事前请先核实。";
    render(<TrustMark testId="m" label="mark" note={note} />);
    const mark = screen.getByTestId("m");
    expect(mark).toHaveAttribute("title", note);
    expect(mark).toHaveAccessibleDescription(note);
    fireEvent.click(mark);
    expect(mark).not.toHaveAttribute("title");
    expect(mark).toHaveAttribute("aria-describedby", screen.getByTestId("m-note").id);
    expect(mark).toHaveAccessibleDescription(note);
    expect(mark).toHaveAccessibleName("mark");
    fireEvent.click(mark);
    expect(mark).toHaveAttribute("title", note);
    expect(mark).not.toHaveAttribute("aria-describedby");
  });
});
