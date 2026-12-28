// #642 slice 1 (web): the owner picks an agent's Claude Code skills; every change is reviewed (file diff) and confirmed.
// [automapal-orcie-fe-4]
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, localSkillsOf } from "../../src/api";
import { EditProfileForm } from "../../src/EditProfileForm";
import { SkillsSection, skillsLoadFor } from "../../src/SkillsSection";
import { setLocale } from "../../src/i18n";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const skill = (name: string, extra: object = {}) => ({ name, source: { kind: "user" }, description: `${name} does things`, files: 3, bytes: 2048, ...extra });
const empty = { added: [], changed: [], removed: [] };

type Call = { method: string; url: string; body?: string };
function fakeApi(handler: (method: string, url: string, body?: string) => Response | undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    calls.push({ method, url: u, ...(init?.body ? { body: String(init.body) } : {}) });
    return handler(method, u, init?.body ? String(init.body) : undefined) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
async function mount(api: Api, extra: object = {}) {
  await api.session();
  render(<SkillsSection api={api} agentId="a1" name="Ada" {...extra} />);
  await screen.findByTestId("skills");
}

describe("#642 skills: api", () => {
  it("builds the query from folders and names, and parses defensively", async () => {
    const { api, calls } = fakeApi(() => json({ skills: [skill("pdf"), { name: "", source: { kind: "user" } }, { name: "x", source: { kind: "weird" } }], picked: ["pdf"], folders: ["/p"], diff: empty }));
    await api.session();
    const v = await api.localSkills("a1", { folders: ["/p", "/q r"], names: ["pdf", "docx"] });
    expect(calls[0]).toEqual({ method: "GET", url: "/api/local/skills?agentId=a1&folder=%2Fp&folder=%2Fq+r&name=pdf&name=docx" });
    expect(v.skills.map((s) => s.name)).toEqual(["pdf"]);
    expect(() => localSkillsOf({ picked: [] })).toThrow();
  });

  it("PUT sends names and folders; a 409 skills_refused carries the refused list", async () => {
    const { api, calls } = fakeApi((m) => m === "PUT" ? json({ error: "refused", code: "skills_refused", refused: [{ name: "big", reason: "over 5 MB" }, { name: 3 }] }, 409) : undefined);
    await api.session();
    const err = await api.setAgentSkills("a1", ["big"], ["/p"]).catch((e: unknown) => e);
    expect(calls[0]).toMatchObject({ method: "PUT", url: "/api/agents/a1/skills", body: JSON.stringify({ names: ["big"], folders: ["/p"] }) });
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).extra?.refused).toEqual([{ name: "big", reason: "over 5 MB" }]);
  });
});

describe("#642 skills: picker", () => {
  it("lists skills with source, size, and refusal; review shows the diff; confirm saves and says it restarts", async () => {
    const { api, calls } = fakeApi((m, u) => {
      if (m === "GET" && u.includes("name=")) return json({ skills: [], picked: [], folders: [], diff: { added: ["pdf/SKILL.md", "pdf/a.py"], changed: [], removed: [] } });
      if (m === "GET") return json({ skills: [skill("pdf"), skill("huge", { refused: "over 200 files", source: { kind: "plugin", plugin: "docs" } })], picked: [], folders: [], diff: empty });
      if (m === "PUT") return json({ names: ["pdf"], folders: [], hash: "h1", files: 2 });
      return undefined;
    });
    await mount(api);
    const rows = await screen.findAllByTestId("skill");
    expect(rows.map((r) => r.getAttribute("data-name"))).toEqual(["pdf", "huge"]);
    expect(rows[0]).toHaveTextContent("Your skills · 3 files · 2.0 KB");
    expect(rows[1]).toHaveTextContent("Plugin docs");
    expect(rows[1]).toHaveTextContent("Can't be copied: over 200 files");
    const picks = screen.getAllByTestId("skill-pick") as HTMLInputElement[];
    expect(picks[1]!.disabled).toBe(true);
    expect(screen.queryByTestId("skills-review-open")).toBeNull();
    fireEvent.click(picks[0]!);
    fireEvent.click(screen.getByTestId("skills-review-open"));
    expect(await screen.findByTestId("skills-diff-added")).toHaveTextContent("Files added (2)pdf/SKILL.mdpdf/a.py");
    expect(screen.getByTestId("skills-review")).toHaveTextContent("Saving restarts Ada's container.");
    fireEvent.click(screen.getByTestId("skills-confirm"));
    expect(await screen.findByTestId("skills-saved")).toHaveTextContent("Saved. Ada's container restarts with these skills.");
    expect(calls.at(-1)).toEqual({ method: "PUT", url: "/api/agents/a1/skills", body: JSON.stringify({ names: ["pdf"] }) });
    expect(screen.queryByTestId("skills-review-open")).toBeNull();
  });

  it("marks a saved skill gone, and unticking everything confirms a remove-all with no preview", async () => {
    const { api, calls } = fakeApi((m) => m === "GET" ? json({ skills: [], picked: ["old"], folders: [], diff: { added: [], changed: [], removed: ["old/SKILL.md"] } })
      : m === "PUT" ? json({ names: [], folders: [], files: 0 }) : undefined);
    await mount(api);
    expect(await screen.findByTestId("skill-gone")).toHaveTextContent("Not on your machine any more.");
    expect(screen.getByTestId("skills-drift")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("skill-pick"));
    fireEvent.click(screen.getByTestId("skills-review-open"));
    expect(screen.getByTestId("skills-review")).toHaveTextContent("This removes every skill from Ada.");
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("skills-confirm"));
    await screen.findByTestId("skills-saved");
    expect(calls.at(-1)).toEqual({ method: "PUT", url: "/api/agents/a1/skills", body: JSON.stringify({ names: [] }) });
  });

  it("shows the refused list from a 409", async () => {
    const { api } = fakeApi((m, u) => m === "GET" ? json({ skills: [skill("big")], picked: [], folders: [], ...(u.includes("name=") ? { diff: empty } : {}) })
      : json({ error: "refused", code: "skills_refused", refused: [{ name: "big", reason: "over 5 MB" }] }, 409));
    await mount(api);
    fireEvent.click(await screen.findByTestId("skill-pick"));
    fireEvent.click(screen.getByTestId("skills-review-open"));
    expect(await screen.findByTestId("skills-review")).toHaveTextContent("No files change.");
    fireEvent.click(screen.getByTestId("skills-confirm"));
    expect(await screen.findByTestId("skills-refused")).toHaveTextContent("big: over 5 MB");
    expect(screen.getByTestId("skills-error")).toHaveTextContent("Some skills can't be copied.");
  });

  it("empty setup says so; Add a folder reloads with it and Enter doesn't submit; a bad folder is refused", async () => {
    const { api, calls } = fakeApi((_m, u) => u.includes("folder=%2Fbad") ? json({ error: "bad", code: "bad_folder" }, 400)
      : u.includes("folder=%2Fproj") ? json({ skills: [skill("lint", { source: { kind: "folder", folder: "/proj" } })], picked: [], folders: ["/proj"], diff: empty })
      : json({ skills: [], picked: [], folders: [], diff: empty }));
    await mount(api);
    expect(await screen.findByTestId("skills-none")).toHaveTextContent("No Claude Code skills found for this user.");
    const input = screen.getByTestId("skills-folder");
    fireEvent.change(input, { target: { value: "relative/path" } });
    fireEvent.click(screen.getByTestId("skills-folder-add"));
    expect(screen.getByTestId("skills-folder-error")).toHaveTextContent("That folder can't be read.");
    fireEvent.change(input, { target: { value: "/bad" } });
    fireEvent.click(screen.getByTestId("skills-folder-add"));
    expect(await screen.findByTestId("skills-folder-error")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "/proj" } });
    const submitted = vi.fn((e: Event) => e.preventDefault());
    input.closest("form")?.addEventListener("submit", submitted);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByTestId("skill")).toHaveTextContent("Folder /proj");
    expect(screen.getByTestId("skills-folders")).toHaveTextContent("Also looking in: /proj");
    expect(calls.at(-1)?.url).toBe("/api/local/skills?agentId=a1&folder=%2Fproj");
  });

  it("without two-step it says so and offers set-up", async () => {
    const onSetUpTwoFactor = vi.fn();
    const { api } = fakeApi(() => json({ error: "2fa", code: "2fa_setup_required" }, 403));
    await mount(api, { onSetUpTwoFactor });
    expect(await screen.findByTestId("skills-needs2fa")).toHaveTextContent("two-step sign-in");
    fireEvent.click(screen.getByTestId("skills-setup-2fa"));
    expect(onSetUpTwoFactor).toHaveBeenCalled();
  });

  it("a 401 signs out", async () => {
    const onSignedOut = vi.fn();
    const { api } = fakeApi(() => json({ error: "signed out", code: "session_expired" }, 401));
    await api.session();
    render(<SkillsSection api={api} agentId="a1" name="Ada" onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
    expect(screen.queryByTestId("skills-load-error")).toBeNull();
  });

  it("a server without the skills routes (404) shows nothing, not an error", async () => {
    const { api, calls } = fakeApi(() => undefined);
    await api.session();
    const { container } = render(<SkillsSection api={api} agentId="a1" name="Ada" />);
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(screen.queryByTestId("skills")).toBeNull());
    expect(screen.queryByTestId("skills-load-error")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });
});

describe("#642 skills: where it shows", () => {
  it("only container agents on a runtime that loads skills", () => {
    expect(skillsLoadFor({ kind: "container", providerId: "claude" })).toBe(true);
    expect(skillsLoadFor({ kind: "container", providerId: "openrouter" })).toBe(true);
    for (const providerId of ["openai", "gemini", "deepseek"]) expect(skillsLoadFor({ kind: "container", providerId })).toBe(false);
    for (const kind of ["host", "external", "connected"]) expect(skillsLoadFor({ kind, providerId: "claude" })).toBe(false);
  });

  it("the profile form renders the slot after the Use section", () => {
    render(<EditProfileForm name="Ada" profile={{ role: "W", description: "", skills: [], startingMemory: "", instructions: "" } as never}
      onSave={async () => undefined} onCancel={() => undefined} skills={<div data-testid="slot" />} />);
    expect(screen.getByTestId("profile-web").compareDocumentPosition(screen.getByTestId("slot")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// #228 zh-CN sweep [automapal-orcie-fe-3]: the refused line and the folder list use the locale's own separators, and one file is "1 file".
describe("#228 skills: separators and plural", () => {
  afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
  const handler = (m: string, u: string) => m === "GET" ? json({ skills: [skill("big", { files: 1 })], picked: [], folders: ["/p", "/q"], ...(u.includes("name=") ? { diff: empty } : {}) })
    : json({ error: "refused", code: "skills_refused", refused: [{ name: "big", reason: "x" }] }, 409);
  it("en: 1 file, comma list", async () => {
    const { api } = fakeApi(handler);
    await mount(api);
    expect(await screen.findByTestId("skill-meta")).toHaveTextContent("Your skills · 1 file · 2.0 KB");
    expect(screen.getByTestId("skills-folders")).toHaveTextContent("Also looking in: /p, /q");
  });
  it("zh-CN: full-width colon on the refused line, 、 between folders", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(handler);
    await mount(api);
    expect(await screen.findByTestId("skill-meta")).toHaveTextContent("你的技能 · 1 个文件 · 2.0 KB");
    expect(screen.getByTestId("skills-folders").textContent).toBe("同时查找：/p、/q");
    fireEvent.click(await screen.findByTestId("skill-pick"));
    fireEvent.click(screen.getByTestId("skills-review-open"));
    fireEvent.click(await screen.findByTestId("skills-confirm"));
    const li = (await screen.findByTestId("skills-refused")).querySelector("li")!;
    expect(li.textContent).toBe("big：x");
    expect(li.querySelector("strong")?.textContent).toBe("big");
  });
});
