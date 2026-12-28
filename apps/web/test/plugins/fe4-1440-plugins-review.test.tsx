// #1440 step 3 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §2, §11 item 8): Review an unapproved row. The row's
// Review reads GET /api/plugins/packages/:pendingId (the upload's shape) and reopens the approve form; a 410 {code:"expired"} says
// so with Choose file and reads the list again. en + zh-CN. Fails on main: Review, api.pluginUpload and the review prop don't exist.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { PluginInstall } from "../../src/PluginInstall";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM" }] }, net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }],
};
const row = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", badge: "verified", state: "unapproved", signInOnly: 0,
  grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [], pendingId: "p_7", ...over,
});

type Answer = () => Response;
async function makeApi(upload: Answer, list: Answer = () => json({ docker: true, plugins: [row()] })) {
  const calls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    calls.push(`${method} ${u}`);
    if (u === "/api/plugins" && method === "GET") return list();
    if (u === "/api/plugins/packages/p_7" && method === "GET") return upload();
    if (u === "/api/plugins/packages/p_7" && method === "DELETE") return new Response(null, { status: 204 });
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}
const withReview = (pendingId = "p_7", seq = 1) => ({ pendingId, seq });

afterEach(() => { act(() => setLocale("en")); });

describe("#1440 api.pluginUpload", () => {
  it("reads GET /api/plugins/packages/:pendingId as the upload's shape, refuses a bad id, and keeps a 410's status", async () => {
    const { api, calls } = await makeApi(() => json({ pendingId: "p_7", badge: "verified", manifest }));
    expect(await api.pluginUpload("p_7")).toMatchObject({ pendingId: "p_7", badge: "verified", manifest: { id: "acme-chat" } });
    expect(calls).toEqual(["GET /api/plugins/packages/p_7"]);
    await expect(api.pluginUpload("../x")).rejects.toThrow("invalid pending id");
    expect(calls).toHaveLength(1);
    const gone = await makeApi(() => json({ code: "expired" }, 410));
    await expect(gone.api.pluginUpload("p_7")).rejects.toMatchObject({ status: 410, code: "expired" });
    const bad = await makeApi(() => json({ pendingId: "p_7" }));
    await expect(bad.api.pluginUpload("p_7")).rejects.toThrow("bad upload answer");
  });
});

describe.each(["en", "zh-CN"] as const)("#1440 Review an unapproved row (%s)", (locale) => {
  it("shows Review only on an unapproved row with a pending upload, named by the row, and hands over its pendingId", async () => {
    act(() => setLocale(locale));
    const { api } = await makeApi(() => json({}), () => json({ docker: true, plugins: [row(), row({ id: "p2", name: "P2", pendingId: undefined }), row({ id: "p3", name: "P3", state: "off" })] }));
    const onReview = vi.fn();
    render(<PluginsInstalledSection api={api} onSignedOut={() => undefined} onReview={onReview} />);
    const rows = await screen.findAllByTestId("plugins-row");
    const review = within(rows[0]!).getByTestId("plugins-review");
    expect(review.textContent).toBe(t("plugins.review"));
    expect(review).toHaveAccessibleDescription("Acme Chat");
    expect(within(rows[1]!).queryByTestId("plugins-review")).toBeNull();
    expect(within(rows[2]!).queryByTestId("plugins-review")).toBeNull();
    fireEvent.click(review);
    expect(onReview).toHaveBeenCalledWith("p_7");
  });

  it("reads the list again when reloadKey moves", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await makeApi(() => json({}));
    const r = render(<PluginsInstalledSection api={api} onSignedOut={() => undefined} reloadKey={0} />);
    await screen.findAllByTestId("plugins-row");
    expect(calls.filter((c) => c === "GET /api/plugins")).toHaveLength(1);
    r.rerender(<PluginsInstalledSection api={api} onSignedOut={() => undefined} reloadKey={1} />);
    await waitFor(() => expect(calls.filter((c) => c === "GET /api/plugins")).toHaveLength(2));
  });

  it("a 200 reopens the approve form on its first field; Cancel drops the upload and the list is read again", async () => {
    act(() => setLocale(locale));
    const { api, calls } = await makeApi(() => json({ pendingId: "p_7", badge: "verified", manifest }));
    const onChanged = vi.fn();
    render(<PluginInstall api={api} onSignedOut={() => undefined} review={withReview()} onChanged={onChanged} />);
    const form = await screen.findByTestId("plugins-approve");
    expect(form).toHaveTextContent("Acme Chat");
    await waitFor(() => expect(form.querySelector("input")).toHaveFocus());
    expect(screen.queryByTestId("plugins-install")).toBeNull();
    fireEvent.keyDown(form, { key: "Escape" });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(calls).toContain("DELETE /api/plugins/packages/p_7");
    expect(screen.getByTestId("plugins-install")).toHaveFocus();
  });

  it("a 410 says the upload expired, focused, with Choose file, and the list is read again", async () => {
    act(() => setLocale(locale));
    const { api } = await makeApi(() => json({ code: "expired" }, 410));
    const onChanged = vi.fn();
    render(<PluginInstall api={api} onSignedOut={() => undefined} review={withReview()} onChanged={onChanged} />);
    const note = await screen.findByTestId("plugins-note");
    expect(note.getAttribute("role")).toBe("alert");
    expect(note.textContent).toBe(t("plugins.approve.expired"));
    await waitFor(() => expect(note).toHaveFocus());
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("plugins-approve")).toBeNull();
    const choose = screen.getByTestId("plugins-choose-file");
    expect(choose.textContent).toBe(t("plugins.approve.chooseFile"));
    fireEvent.click(choose);
    expect(screen.queryByTestId("plugins-note")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("plugins-install-file")).toHaveFocus());
  });

  it("another failure says it couldn't be read, focused; a 401 signs out", async () => {
    act(() => setLocale(locale));
    const { api } = await makeApi(() => json({ error: "boom" }, 500));
    const r = render(<PluginInstall api={api} onSignedOut={() => undefined} review={withReview()} />);
    const err = await screen.findByTestId("plugins-install-error");
    expect(err.textContent).toBe(t("plugins.install.err.other"));
    await waitFor(() => expect(err).toHaveFocus());
    r.unmount();
    const out = await makeApi(() => json({ error: "signed_out", code: "session_expired" }, 401));
    const signedOut = vi.fn();
    render(<PluginInstall api={out.api} onSignedOut={signedOut} review={withReview()} />);
    await waitFor(() => expect(signedOut).toHaveBeenCalled());
  });

  it("pressing Review again reads the upload again", async () => {
    act(() => setLocale(locale));
    const upload = vi.fn(() => json({ pendingId: "p_7", badge: "verified", manifest }));
    const { api } = await makeApi(upload);
    const r = render(<PluginInstall api={api} onSignedOut={() => undefined} review={withReview("p_7", 1)} />);
    await screen.findByTestId("plugins-approve");
    r.rerender(<PluginInstall api={api} onSignedOut={() => undefined} review={withReview("p_7", 2)} />);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
  });
});
