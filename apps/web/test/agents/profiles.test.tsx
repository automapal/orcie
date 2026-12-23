import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeAgent, profileLength } from "../../src/api";
import { EditProfileForm } from "../../src/EditProfileForm";
import { createErrorText, profileErrorText } from "../../src/formError";
import { applyEvent, clearLive, initialState } from "../../src/stream-state";
import type { AgentView, StreamEvent } from "../../src/contract";

function okFetch(body: unknown, status = 200) {
  return vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}
async function signedIn(f: ReturnType<typeof okFetch>) {
  const api = new Api({ fetch: f as unknown as typeof fetch });
  f.mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: "t", user: { id: "u", name: "o", role: "owner" } }), { status: 200 }));
  await api.session();
  return api;
}
const agent = { id: "ada", name: "ada", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-ada", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "Writer", description: "", instructions: "" } } as unknown as AgentView;

describe("profile api", () => {
  it("PATCHes a closed body with only the given fields, with the CSRF token", async () => {
    const f = okFetch(agent);
    const api = await signedIn(f);
    f.mockResolvedValueOnce(new Response(JSON.stringify(agent), { status: 200 }));
    await api.updateAgentProfile("ada", { role: "Writer", instructions: "" });
    const [url, init] = f.mock.calls.at(-1)!;
    expect(url).toBe("/api/agents/ada");
    expect(init!.method).toBe("PATCH");
    expect((init!.headers as Record<string, string>)["X-CSRF-Token"]).toBe("t");
    expect(JSON.parse(init!.body as string)).toEqual({ profile: { role: "Writer", instructions: "" } });
  });
  it("refuses a bad id or an over-long field before sending", async () => {
    const f = okFetch(agent);
    const api = await signedIn(f);
    await expect(api.updateAgentProfile("../x", { role: "a" })).rejects.toThrow();
    await expect(api.updateAgentProfile("ada", { role: "x".repeat(61) })).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("counts characters as code points, as the server does", () => {
    expect(profileLength("😀".repeat(60))).toBe(60);
  });
  it("keeps the refusal code and a known field from a 400, and drops an unknown field", async () => {
    const f = okFetch({});
    const api = await signedIn(f);
    f.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x", code: "profile_too_long", field: "description" }), { status: 400 }));
    const e = await api.updateAgentProfile("ada", { description: "d" }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect([e.code, e.field]).toEqual(["profile_too_long", "description"]);
    f.mockResolvedValueOnce(new Response(JSON.stringify({ code: "profile_too_long", field: "<b>" }), { status: 400 }));
    const e2 = await api.updateAgentProfile("ada", { description: "d" }).catch((x) => x);
    expect(e2.field).toBeUndefined();
  });
  it("sends a non-empty profile on create and nothing when every field is empty", async () => {
    const f = okFetch(agent);
    const api = await signedIn(f);
    f.mockResolvedValueOnce(new Response(JSON.stringify(agent), { status: 201 }));
    await api.createAgent({ name: "ada", providerId: "fake", profile: { role: "Writer" } });
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string)).toEqual({ name: "ada", providerId: "fake", profile: { role: "Writer" } });
    f.mockResolvedValueOnce(new Response(JSON.stringify(agent), { status: 201 }));
    await api.createAgent({ name: "ada", providerId: "fake", profile: {} });
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string)).toEqual({ name: "ada", providerId: "fake" });
  });
  it("fills a missing profile and workingIn, and drops malformed workingIn ids", () => {
    const a = normalizeAgent({ ...agent, profile: undefined, workingIn: ["room1", "../x", 3] } as unknown as AgentView);
    expect(a.profile).toEqual({ role: "", description: "", instructions: "", skills: "", startingMemory: "" });
    expect(a.workingIn).toEqual(["room1"]);
  });
});

describe("profile error text", () => {
  it("names the field that is too long, in the client's own words", () => {
    expect(profileErrorText(new ApiError(400, "profile_too_long", "instructions"))).toBe("Instructions is too long. The most it can be is 4,000 characters.");
    expect(createErrorText(new ApiError(400, "profile_too_long", "role"), "agent")).toContain("Role is too long");
    expect(profileErrorText(new ApiError(400, "profile_too_long"))).toContain("Role can be up to 60");
  });
});

describe("profile editor", () => {
  const profile = { role: "Writer", description: "Writes copy", instructions: "Be brief" };
  it("sends only what changed, and an emptied field as \"\"", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={profile} onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    fireEvent.change(screen.getByTestId("profile-instructions"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ profile: { role: "Editor", instructions: "" } }));
  });
  it("shows profile text as text, never as markup", () => {
    render(<EditProfileForm name="ada" profile={{ role: "<img src=x onerror=alert(1)>", description: "", instructions: "" }} onSave={vi.fn()} onCancel={() => undefined} />);
    expect(document.querySelector("img")).toBeNull();
    expect((screen.getByTestId("profile-role") as HTMLInputElement).value).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("workingIn from agent events", () => {
  it("keeps the latest list per agent, empties it on idle, and drops it on reconnect", () => {
    let s = applyEvent(initialState(), { id: 1, type: "agent", agentId: "ada", status: "working", workingIn: ["room1", "dm-ada"] } as StreamEvent);
    expect(s.agentWorkingIn["ada"]).toEqual(["room1", "dm-ada"]);
    s = applyEvent(s, { id: 2, type: "agent", agentId: "ada", status: "working", workingIn: ["room1"] } as StreamEvent);
    expect(s.agentWorkingIn["ada"]).toEqual(["room1"]);
    s = applyEvent(s, { id: 3, type: "agent", agentId: "ada", status: "idle" } as StreamEvent);
    expect(s.agentWorkingIn["ada"]).toEqual([]);
    s = applyEvent(s, { id: 4, type: "agent", agentId: "ada", status: "working", workingIn: ["room1", "../x"] } as StreamEvent);
    expect(s.agentWorkingIn["ada"]).toEqual(["room1"]);
    expect(clearLive(s).agentWorkingIn).toEqual({});
    expect(clearLive(s).agents).toEqual({});
  });
});

describe("web access toggle", () => {
  const profile = { role: "", description: "", instructions: "" };
  it("turning web on needs the acknowledgement, then sends only web", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={profile} web={false} onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-web")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("profile-web"));
    expect(screen.getByTestId("web-warning")).toHaveTextContent("open internet");
    expect(screen.getByTestId("profile-save")).toBeDisabled();
    fireEvent.click(screen.getByTestId("web-confirm"));
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ web: true }));
  });
  it("the browser switch is disabled while web is off and is sent on its own when changed", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={profile} web onSave={onSave} onCancel={() => undefined} />);
    const b = screen.getByTestId("profile-browser");
    expect(b).not.toBeChecked();
    expect(b).toBeEnabled();
    expect(screen.queryByTestId("browser-restart")).toBeNull();
    fireEvent.click(b);
    expect(screen.getByTestId("browser-restart")).toHaveTextContent("restarts ada's container");
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ browser: true }));
  });
  it("with web off the browser can't be turned on, and turning web off turns the browser off", async () => {
    const { unmount } = render(<EditProfileForm name="ada" profile={profile} web={false} browser onSave={vi.fn()} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-browser")).toBeDisabled();
    expect(screen.getByTestId("profile-browser")).not.toBeChecked();
    expect(screen.getByTestId("browser-needs-web")).toBeInTheDocument();
    unmount();
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={profile} web browser onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-browser")).toBeChecked();
    fireEvent.click(screen.getByTestId("profile-web"));
    expect(screen.getByTestId("profile-browser")).toBeDisabled();
    expect(screen.getByTestId("profile-browser")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ web: false, browser: false }));
  });
  it("no browser switch where it isn't allowed, and needs_web has its own text", () => {
    render(<EditProfileForm name="hr" profile={profile} web browserAllowed={false} onSave={vi.fn()} onCancel={() => undefined} />);
    expect(screen.queryByTestId("profile-browser")).toBeNull();
    expect(profileErrorText(new ApiError(400, "needs_web"))).toBe("The browser needs web access. Turn web access on first.");
    expect(profileErrorText(new ApiError(409, "browser_unavailable"))).toBe("The browser isn't available in this version yet.");
  });
  it("a browser_unavailable refusal of a browser-only save unticks the browser and says why", async () => {
    const onSave = vi.fn(async () => { throw new ApiError(409, "browser_unavailable"); });
    render(<EditProfileForm name="ada" profile={profile} web onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("browser-note")).toHaveTextContent("only the public internet");
    fireEvent.click(screen.getByTestId("profile-browser"));
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(screen.getByTestId("form-error")).toHaveTextContent("isn't available in this version yet"));
    expect(screen.getByTestId("profile-browser")).not.toBeChecked();
    expect(screen.getByTestId("profile-web")).toBeChecked();
  });
  it("the api sends browser at the top level and reads it strictly", async () => {
    const f = okFetch(agent);
    const api = await signedIn(f);
    f.mockResolvedValueOnce(new Response(JSON.stringify({ ...agent, browser: "yes" }), { status: 200 }));
    const v = await api.updateAgent("ada", { browser: true });
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string)).toEqual({ browser: true });
    expect(v.browser).toBe(false);
  });
  it("turning web off needs no acknowledgement", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={profile} web onSave={onSave} onCancel={() => undefined} />);
    fireEvent.click(screen.getByTestId("profile-web"));
    expect(screen.queryByTestId("web-warning")).toBeNull();
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ web: false }));
  });
  it("the api sends web at the top level, with or without profile, and reads web strictly", async () => {
    const f = okFetch(agent);
    const api = await signedIn(f);
    f.mockResolvedValueOnce(new Response(JSON.stringify(agent), { status: 200 }));
    await api.updateAgent("ada", { web: true });
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string)).toEqual({ web: true });
    f.mockResolvedValueOnce(new Response(JSON.stringify(agent), { status: 200 }));
    await api.updateAgent("ada", { profile: { role: "R" }, web: false });
    expect(JSON.parse(f.mock.calls.at(-1)![1]!.body as string)).toEqual({ profile: { role: "R" }, web: false });
    await expect(api.updateAgent("ada", {})).rejects.toThrow();
    expect(normalizeAgent({ ...agent, web: "yes" } as unknown as AgentView).web).toBe(false);
  });
});

describe("skills and starting memory (GAPS Profile)", () => {
  it("edits both, sends only what changed, and keeps an older profile without them working", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={{ role: "Writer", description: "", instructions: "" }} onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-skills")).toHaveValue("");
    expect(screen.getByTestId("profile-memory-section")).not.toHaveAttribute("open");
    fireEvent.change(screen.getByTestId("profile-skills"), { target: { value: "SEO, copy" } });
    fireEvent.change(screen.getByTestId("profile-memory"), { target: { value: "Ana runs marketing." } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ profile: { skills: "SEO, copy", startingMemory: "Ana runs marketing." } }));
  });
  it("opens the starting memory when it has text, and blocks text over the limit", () => {
    render(<EditProfileForm name="ada" profile={{ role: "", description: "", instructions: "", skills: "Go", startingMemory: "notes" }} onSave={vi.fn()} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-memory-section")).toHaveAttribute("open");
    fireEvent.change(screen.getByTestId("profile-skills"), { target: { value: "s".repeat(301) } });
    expect(screen.getByTestId("profile-save")).toBeDisabled();
  });
  it("the client checks the new limits before sending", async () => {
    const api = new Api({ fetch: vi.fn() as never });
    await expect(api.updateAgent("a_x", { profile: { startingMemory: "m".repeat(4001) } })).rejects.toThrow("invalid profile startingMemory");
  });
});

describe("team in Profile (GAPS Profile)", () => {
  it("shows the current team and sends a change as org.team only", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<EditProfileForm name="ada" profile={{ role: "", description: "", instructions: "" }} team="Copy" onSave={onSave} onCancel={() => undefined} />);
    expect(screen.getByTestId("profile-team")).toHaveValue("Copy");
    expect(screen.getByTestId("profile-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("profile-team"), { target: { value: " Marketing " } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ org: { team: "Marketing" } }));
  });
});
