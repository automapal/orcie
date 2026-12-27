// #642 slice 4 (web): Codex (openai) and Gemini container agents get the connectors form too, with a note that the tools still
// come from the owner's Claude Code setup; limited providers still don't (host agents get the form, #780, but no note). [automapal-orcie-fe-4]
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection, connectorsLoadFor } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";
import { SkillsSection, skillsLoadFor } from "../../src/SkillsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools: [{ name: "search" }], refreshedAt: "2026-12-22T10:00:00Z" });

function fakeApi(handler: (method: string, url: string) => Response | undefined) {
  const urls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [] });
    urls.push(u);
    return handler(init?.method ?? "GET", u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, urls };
}
afterEach(() => { act(() => setLocale("en")); });

async function mount(providerId?: string) {
  const { api } = fakeApi((m) => m === "GET" ? json({ servers: [], connectors: [conn("linear")] }) : undefined);
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" {...(providerId ? { providerId } : {})} />);
  await screen.findByTestId("connector");
}

describe("#642 slice 4: who gets the connectors form", () => {
  it("Claude Code, Codex, Gemini and host agents (the server's rule, #780); not limited providers", () => {
    for (const p of ["claude", "openai", "gemini"]) expect(connectorsLoadFor({ kind: "container", providerId: p })).toBe(true);
    expect(connectorsLoadFor({ kind: "host", providerId: "host" })).toBe(true);
    for (const p of ["openrouter", "local", "deepseek", "constructor", "toString", ""]) expect(connectorsLoadFor({ kind: "container", providerId: p })).toBe(false);
  });
});

describe("#642 slice 4: the runner note", () => {
  it("a Codex agent is told Orcie serves the ticked tools to Codex", async () => {
    await mount("openai");
    const note = screen.getByTestId("connectors-runner");
    expect(note.textContent).toBe("Ada runs on Codex. Orcie still reads these servers from your Claude Code setup and serves the tools you tick to Codex itself: you don't set them up in Codex.");
  });

  it("a Gemini agent, in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    await mount("gemini");
    expect(screen.getByTestId("connectors-runner").textContent).toBe("Ada 运行在 Gemini CLI 上。Orcie 仍从你的 Claude Code 设置里读取这些服务器，并把你勾选的工具直接提供给 Gemini CLI：不需要在 Gemini CLI 里另外设置。");
  });

  it("no note for Claude Code, or when the provider isn't known", async () => {
    await mount("claude");
    expect(screen.queryByTestId("connectors-runner")).toBeNull();
    cleanup();
    await mount();
    expect(screen.queryByTestId("connectors-runner")).toBeNull();
  });
});

describe("#642 slice 4: Settings → Connectors counts Codex and Gemini agents", () => {
  it("reads their picks and lists them under Used by; an OpenRouter agent is still skipped", async () => {
    const { api, urls } = fakeApi((_m, u) => {
      if (u === "/api/agents") return json({ agents: [
        { id: "a1", name: "Ada", kind: "container", providerId: "openai", dmId: "dm-a1", profile: {}, org: {} },
        { id: "a2", name: "Bo", kind: "container", providerId: "gemini", dmId: "dm-a2", profile: {}, org: {} },
        { id: "a3", name: "Cy", kind: "container", providerId: "openrouter", dmId: "dm-a3", profile: {}, org: {} },
      ] });
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear")] });
      if (u.startsWith("/api/local/mcp?agentId=")) return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["search"] }] });
      return undefined;
    });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("connectors-settings-row");
    await waitFor(() => expect(within(row).getByTestId("connectors-settings-users").textContent).toContain("Ada, Bo"));
    expect(urls.some((u) => u.includes("a3"))).toBe(false);
  });
});

describe("#642 slice 4: skills for host agents", () => {
  it("a host agent gets the picker; a host-kind Claude agent still doesn't", () => {
    expect(skillsLoadFor({ kind: "host", providerId: "host" })).toBe(true);
    expect(skillsLoadFor({ kind: "host", providerId: "claude" })).toBe(false);
  });

  for (const [locale, text] of [
    ["en", "Ada is linked to a tmux session you started, which uses your own Claude Code skills. Orcie can't set them for it."],
    ["zh-CN", "Ada 已关联到你自己启动的 tmux 会话，使用的是你自己的 Claude Code 技能。Orcie 无法为它设置技能。"],
  ] as const) {
    it(`a linked host agent's save says why (${locale})`, async () => {
      act(() => setLocale(locale));
      const skill = { name: "pdf", source: { kind: "user" }, description: "pdf", files: 1, bytes: 10 };
      const { api } = fakeApi((m, u) => m === "GET" ? json({ skills: [skill], picked: [], folders: [], ...(u.includes("name=") ? { diff: { added: [], changed: [], removed: [] } } : {}) })
        : json({ error: "linked", code: "host_linked" }, 409));
      await api.session();
      render(<SkillsSection api={api} agentId="a1" name="Ada" />);
      fireEvent.click(await screen.findByTestId("skill-pick"));
      fireEvent.click(screen.getByTestId("skills-review-open"));
      await screen.findByTestId("skills-review");
      fireEvent.click(screen.getByTestId("skills-confirm"));
      expect((await screen.findByTestId("skills-error")).textContent).toBe(text);
    });
  }
});
