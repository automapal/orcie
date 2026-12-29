// @vitest-environment jsdom
// #1633 (D1632 §5 slice 6): permission keys in the shell and Settings → People → Roles. [automapal-orcie-fe-3]
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Api as ApiClient, ApiError, type Api } from "../../src/api";
import { RolesSection } from "../../src/RolesSection";
import { listedSections } from "../../src/SettingsPage";
import { samePerms, shellGates } from "../../src/permGates";
import { OWNER_ONLY_PERMISSIONS, type PermissionKey } from "../../src/contract";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };

describe("#1633 shell gates", () => {
  it("no perms opens every gate (today's view); a list closes what it lacks", () => {
    expect(Object.values(shellGates(undefined)).every(Boolean)).toBe(true);
    expect(shellGates(["rooms.read", "agents.view"])).toEqual({ agents: true, manageAgents: false, people: false, audit: false, vault: false });
    expect(samePerms(undefined, undefined)).toBe(true);
    expect(samePerms(["rooms.read"], ["rooms.read"])).toBe(true);
    expect(samePerms(["rooms.read"], undefined)).toBe(false);
  });
  it("Settings hides plugins/skills without settings.plugins and Usage without settings.billing", () => {
    const all = listedSections({});
    expect(all).toContain("connectors");
    expect(all).toContain("usage");
    const none = listedSections({ perms: [] });
    for (const id of ["connectors", "skills", "usage"] as const) expect(none).not.toContain(id);
    expect(none).toContain("account");
    expect(listedSections({ perms: ["settings.billing"] })).toContain("usage");
    expect(listedSections({ scoped: true, perms: [] })).toEqual(["security", "notifications"]); // #1660 slice 3 [automapal-orcie-fe-2]: Security for everyone
  });
});

describe("#1633 Api: session perms and the roles stub", () => {
  const client = (route: (u: string, init?: RequestInit) => Response) =>
    new ApiClient({ fetch: (async (u: string, init?: RequestInit) => route(String(u), init)) as unknown as typeof fetch });
  it("reads perms from the session; absent stays undefined", async () => {
    const a = client(() => json({ ...session, perms: ["audit.view", "nope", "rooms.read"] }));
    await a.session();
    expect(a.perms).toEqual(["rooms.read", "audit.view"]);
    const b = client(() => json(session));
    await b.session();
    expect(b.perms).toBeUndefined();
  });
  it("roles come from the server's list, ceilings lose owner-only keys, and a save never sends past the ceiling", async () => {
    const sent: unknown[] = [];
    const a = client((u, init) => {
      if (u.endsWith("/api/session")) return json(session);
      if (init?.method === "PUT") { sent.push(JSON.parse(String(init.body))); return json({ role: "viewer", perms: ["agents.view", "settings.signin"], ceiling: ["rooms.read", "agents.view"], fixed: false }); }
      return json({ roles: [
        { role: "owner", perms: ["rooms.read", "settings.billing"], ceiling: ["rooms.read", "settings.billing"], fixed: true },
        { role: "member", perms: ["rooms.read", "settings.billing", "nope"], ceiling: ["rooms.post", "rooms.read", "settings.billing", "agents.view"], fixed: false },
        { role: "viewer", perms: ["rooms.post", "agents.view"], ceiling: ["rooms.read", "agents.view"], fixed: false },
      ] });
    });
    await a.session();
    const roles = await a.rolePerms();
    expect(roles).toEqual({ member: { perms: ["rooms.read"], ceiling: ["rooms.read", "rooms.post", "agents.view"] }, viewer: { perms: ["agents.view"], ceiling: ["rooms.read", "agents.view"] } });
    await expect(a.saveRolePerms("viewer", ["agents.view", "rooms.post", "settings.plugins"] as PermissionKey[], roles.viewer.ceiling)).resolves.toEqual(["agents.view"]);
    expect(sent).toEqual([{ perms: ["agents.view"] }]);
  });
  it("a list with a role missing offers that role nothing", async () => {
    const a = client((u) => u.endsWith("/api/session") ? json(session) : json({ roles: [{ role: "member", perms: ["rooms.read"], ceiling: ["rooms.read"], fixed: false }] }));
    await a.session();
    await expect(a.rolePerms()).resolves.toEqual({ member: { perms: ["rooms.read"], ceiling: ["rooms.read"] }, viewer: { perms: [], ceiling: [] } });
  });
});

describe("#1633 Settings → People → Roles", () => {
  const fake = (over: Partial<Record<"rolePerms" | "saveRolePerms", unknown>> = {}) => ({
    rolePerms: vi.fn().mockResolvedValue({
      member: { perms: ["rooms.read", "rooms.post", "agents.view", "agents.manage"], ceiling: ["rooms.read", "rooms.post", "agents.view", "agents.manage"] },
      viewer: { perms: ["rooms.read", "agents.view"], ceiling: ["rooms.read", "agents.view"] },
    }),
    saveRolePerms: vi.fn(async (_r: string, keys: PermissionKey[]) => keys),
    ...over,
  }) as unknown as Api;
  it("offers only each role's ceiling, never an owner-only one", async () => {
    render(<RolesSection api={fake()} onSignedOut={() => {}} />);
    await screen.findByTestId("roles-role-member");
    const boxes = screen.getAllByRole("checkbox").map((b) => b.getAttribute("data-testid"));
    expect(boxes).toEqual(["roles-perm-member-rooms.read", "roles-perm-member-rooms.post", "roles-perm-member-agents.view", "roles-perm-member-agents.manage",
      "roles-perm-viewer-rooms.read", "roles-perm-viewer-agents.view"]);
    for (const k of OWNER_ONLY_PERMISSIONS) expect(boxes.some((b) => b?.endsWith(k))).toBe(false);
    expect(screen.getByRole("group", { name: "Member" })).toBeTruthy();
  });
  it("removing a key and saving sends the narrower list, says so politely, and the key can be added back", async () => {
    const api = fake();
    render(<RolesSection api={api} onSignedOut={() => {}} />);
    const save = await screen.findByTestId("roles-save-viewer");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("roles-perm-viewer-agents.view"));
    expect(save.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("roles-status").textContent).toBe("Viewer role saved."));
    expect(api.saveRolePerms).toHaveBeenCalledWith("viewer", ["rooms.read"], ["rooms.read", "agents.view"]);
    const box = screen.getByTestId("roles-perm-viewer-agents.view") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    fireEvent.click(save);
    await waitFor(() => expect(api.saveRolePerms).toHaveBeenLastCalledWith("viewer", ["rooms.read", "agents.view"], ["rooms.read", "agents.view"]));
  });
  it("a save without the owner's second step says to set it up, as an alert", async () => {
    const api = fake({ saveRolePerms: vi.fn().mockRejectedValue(new ApiError(403, "2fa_setup_required")) });
    render(<RolesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-perm-member-rooms.post"));
    fireEvent.click(screen.getByTestId("roles-save-member"));
    const alert = await screen.findByTestId("roles-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("Saving roles needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again.");
  });
  it("a refused save is an alert", async () => {
    const api = fake({ saveRolePerms: vi.fn().mockRejectedValue(new ApiError(500, "internal")) });
    render(<RolesSection api={api} onSignedOut={() => {}} />);
    fireEvent.click(await screen.findByTestId("roles-perm-member-agents.manage"));
    fireEvent.click(screen.getByTestId("roles-save-member"));
    expect((await screen.findByTestId("roles-error")).getAttribute("role")).toBe("alert");
  });
  it("a load that throws at once is the section's alert, not a crash of the page around it", async () => {
    const api = fake({ rolePerms: vi.fn(() => { throw new ApiError(500, "internal"); }) });
    render(<main><p data-testid="around">People</p><RolesSection api={api} onSignedOut={() => {}} /></main>);
    expect((await screen.findByTestId("roles-error")).getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("around")).toBeTruthy();
  });
});
