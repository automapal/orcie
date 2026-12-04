import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeAgent, profileLength } from "../src/api";
import { CreateAgentForm } from "../src/CreateAgentForm";
import { EditProfileForm } from "../src/EditProfileForm";
import { createErrorText, profileErrorText } from "../src/formError";
import { applyEvent, clearLive, initialState } from "../src/stream-state";
import type { AgentView, StreamEvent } from "../src/contract";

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
    expect(a.profile).toEqual({ role: "", description: "", instructions: "" });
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

describe("hire form profile fields", () => {
  const providers = [{ id: "fake", label: "fake", ready: true }];
  it("sends role and description that were filled, and counts as you type", async () => {
    const onCreate = vi.fn(async () => undefined);
    render(<CreateAgentForm providers={providers} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "ada" } });
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Writer" } });
    expect(screen.getByTestId("profile-role-count")).toHaveTextContent("6/60");
    fireEvent.click(screen.getByTestId("agent-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({ name: "ada", providerId: "fake", profile: { role: "Writer" } }));
  });
  it("blocks Create while a field is over its limit, and marks it", () => {
    render(<CreateAgentForm providers={providers} onCreate={vi.fn()} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "ada" } });
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("agent-create")).toBeDisabled();
    expect(screen.getByTestId("profile-role")).toHaveAttribute("aria-invalid", "true");
  });
  it("shows the server's too-long refusal against the named field", async () => {
    const onCreate = vi.fn(async () => { throw new ApiError(400, "profile_too_long", "description"); });
    render(<CreateAgentForm providers={providers} onCreate={onCreate} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("agent-name"), { target: { value: "ada" } });
    fireEvent.change(screen.getByTestId("profile-description"), { target: { value: "d" } });
    fireEvent.click(screen.getByTestId("agent-create"));
    expect(await screen.findByTestId("form-error")).toHaveTextContent("Description is too long. The most it can be is 200 characters.");
    expect(screen.getByTestId("profile-description")).toHaveAttribute("aria-invalid", "true");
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
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ role: "Editor", instructions: "" }));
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
