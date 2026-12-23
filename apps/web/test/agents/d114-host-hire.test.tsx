// D114 on the page: Hire → "Run on this Mac". Only offered when onHireHost is given (first owner, switch on); asks for a
// folder, forces Claude, hides Size and the provider pick, hires directly, and says plainly why a folder was refused.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm, hostFolderOk, hostHireErrorText } from "../../src/HireForm";
import { Api, ApiError, hostOf } from "../../src/api";

const providers = async () => [
  { id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5", "claude-sonnet-5-5"], defaultModel: "claude-opus-5-5" },
  { id: "codex", name: "Codex", signedIn: true, models: ["gpt-x"], defaultModel: "gpt-x" },
];
const base = { agents: [{ id: "bo", name: "Bo" }], takenNames: ["Bo"], loadProviders: providers, onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };

describe("D114: Run on this Mac in Hire", () => {
  it("isn't offered without onHireHost", async () => {
    render(<HireForm {...base} side />);
    await screen.findByTestId("hire-provider");
    expect(screen.queryByTestId("hire-where")).toBeNull();
  });
  it("asks for a folder, hides size and provider, and hires directly with Claude", async () => {
    const onHireHost = vi.fn(async () => undefined);
    const onDone = vi.fn();
    render(<HireForm {...base} side onDone={onDone} onHireHost={onHireHost} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
    expect(screen.queryByTestId("hire-provider")).toBeNull();
    expect(screen.queryByTestId("hire-size")).toBeNull();
    expect(screen.queryByTestId("hire-notes")).toBeNull();
    expect(screen.getByTestId("hire-host-warn")).toHaveTextContent("runs as you");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Web developer" } });
    expect(screen.getByTestId("hire-submit")).toBeDisabled();
    expect(screen.getByTestId("hire-why")).toHaveTextContent("give it a folder");
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "projects" } });
    expect(screen.getByTestId("hire-host-folder-error")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: " ~/projects/site " } });
    fireEvent.change(screen.getByTestId("hire-host-model"), { target: { value: "claude-sonnet-5-5" } });
    fireEvent.change(screen.getByTestId("hire-manager"), { target: { value: "Bo" } });
    expect(screen.getByTestId("hire-submit")).toHaveTextContent("Hire it on this Mac");
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(onHireHost).toHaveBeenCalledWith({ name: "Site", folder: "~/projects/site", model: "claude-sonnet-5-5", role: "Web developer",
      skills: "", startingMemory: "", team: "", managerName: "Bo", purpose: "" }));
    expect(onDone).not.toHaveBeenCalled();
  });
  it("says why a folder was refused, and back to a container writes to HR again", async () => {
    const onDone = vi.fn();
    render(<HireForm {...base} side onDone={onDone} onHireHost={vi.fn(async () => { throw new ApiError(400, "folder_outside_home"); })} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "/etc/site" } });
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(await screen.findByTestId("hire-host-error")).toHaveTextContent("inside your home folder");
    fireEvent.click(screen.getByTestId("hire-where-container").querySelector("input")!);
    expect(screen.queryByTestId("hire-host-error")).toBeNull();
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone).toHaveBeenCalledWith(expect.stringContaining("Please hire an agent named Site."));
  });
  it("has a sentence for every folder code and the other refusals", () => {
    for (const c of ["folder_not_absolute", "folder_missing", "folder_outside_home", "folder_is_home", "folder_in_data", "host_agents_off", "first_owner_only", "host_claude_only", "host_no_container_options"])
      expect(hostHireErrorText(new ApiError(400, c))).not.toBe(hostHireErrorText(new Error("x")));
    expect(hostFolderOk("~/a")).toBe(true);
    expect(hostFolderOk("/srv/x/a")).toBe(true);
    for (const bad of ["", "~", "~/", "a/b", "/", "/a\nb"]) expect(hostFolderOk(bad)).toBe(false);
  });
  it("api: posts host hires closed and refuses container options with them", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url === "/api/session") return new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ id: "site", name: "Site", host: { folder: "/srv/o/projects/site", state: "running" } }), { status: 201, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    const a = await api.createAgent({ name: "Site", providerId: "claude", model: "claude-opus-5-5", host: { folder: "~/projects/site" } });
    expect(calls.at(-1)!.body).toEqual({ name: "Site", providerId: "claude", model: "claude-opus-5-5", host: { folder: "~/projects/site" } });
    expect(a.host).toEqual({ folder: "/srv/o/projects/site", state: "running" });
    await expect(api.createAgent({ name: "S", providerId: "codex", host: { folder: "~/a" } })).rejects.toThrow();
    await expect(api.createAgent({ name: "S", providerId: "claude", web: true, host: { folder: "~/a" } })).rejects.toThrow();
    await expect(api.createAgent({ name: "S", providerId: "claude", host: { folder: "" } })).rejects.toThrow();
  });
  it("hostOf keeps only a usable host view", () => {
    expect(hostOf(undefined)).toBeUndefined();
    expect(hostOf({ folder: "" })).toBeUndefined();
    expect(hostOf({ folder: "/a", state: "crashed", off: true })).toEqual({ folder: "/a", state: "crashed", off: true });
    expect(hostOf({ folder: "/a", state: "weird" })).toEqual({ folder: "/a", state: "stopped" });
  });
});
