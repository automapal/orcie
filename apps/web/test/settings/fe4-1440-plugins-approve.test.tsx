// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §3, §4, §7, §9): Install a plugin. Upload, the
// refusals in core's words, the approval form built from the manifest with its untick rules, the unsigned tick, and secret values
// that are sent once at approve and never kept.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, PluginRefusedError, pluginPendingOf, type Api, type PluginApproval, type PluginPending } from "../../src/api";
import type { PluginManifest } from "../../src/contract";
import { PluginInstall } from "../../src/PluginInstall";
import { initialGrants, netKey, PEOPLE_LINK, peopleOffNote, portKey, secretKey, secretValues, setGrant, toGrants } from "../../src/pluginGrants";

const CANARY = "canary-s3cret-9f2b";
const manifest: PluginManifest = {
  id: "acme-chat", name: "Acme {name} Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { signin: [{ id: "sso", label: "Acme SSO" }], notify: [{ id: "dm", label: "Acme DM", link: true }], hooks: [{ path: "events" }] },
  net: ["api.acme.example", "files.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }, { name: "ACME_FILES", label: "Files key", hosts: ["api.acme.example", "files.acme.example"] }],
  people: ["link"],
};
const pending = (badge: PluginPending["badge"] = "verified", m: PluginManifest = manifest): PluginPending => ({ pendingId: "p_1", badge, manifest: m });

describe("#1440 pluginGrants", () => {
  it("starts with everything ticked and sends it all", () => {
    const s = initialGrants(manifest);
    expect(toGrants(manifest, s)).toEqual({ ports: manifest.ports, net: manifest.net, secrets: ["ACME_TOKEN", "ACME_FILES"], people: ["link"] });
  });
  it("unticking a host unticks the slots that need it, with the host as the reason; ticking a slot ticks its hosts again", () => {
    let s = setGrant(manifest, initialGrants(manifest), netKey("files.acme.example"), false);
    expect(s.on.has(secretKey("ACME_FILES"))).toBe(false);
    expect(s.on.has(secretKey("ACME_TOKEN"))).toBe(true);
    expect(s.autoOff.get(secretKey("ACME_FILES"))).toBe("files.acme.example");
    s = setGrant(manifest, s, secretKey("ACME_FILES"), true);
    expect(s.on.has(netKey("files.acme.example"))).toBe(true);
    expect(s.autoOff.size).toBe(0);
  });
  it("leaves out a port kind with nothing ticked, ignores unknown keys, and drops values of unticked slots", () => {
    let s = setGrant(manifest, initialGrants(manifest), portKey("hooks", "events"), false);
    expect(setGrant(manifest, s, "net:evil.example", true)).toBe(s);
    expect(toGrants(manifest, s).ports).toEqual({ signin: manifest.ports.signin, notify: manifest.ports.notify });
    s = setGrant(manifest, s, secretKey("ACME_TOKEN"), false);
    expect(secretValues(manifest, s, (n) => (n === "ACME_TOKEN" ? CANARY : n === "ACME_FILES" ? "" : "x"))).toEqual({});
  });
  it("notes that sign-in is refused without people:link only while a sign-in port stays ticked", () => {
    let s = setGrant(manifest, initialGrants(manifest), PEOPLE_LINK, false);
    expect(peopleOffNote(manifest, s)).toBe(true);
    s = setGrant(manifest, s, portKey("signin", "sso"), false);
    expect(peopleOffNote(manifest, s)).toBe(false);
  });
});

describe("#1440 pluginPendingOf", () => {
  it("keeps a good answer and reads an unknown badge as unsigned", () => {
    expect(pluginPendingOf({ pendingId: "p_1", badge: "verified", manifest })?.manifest.secrets).toEqual(manifest.secrets);
    expect(pluginPendingOf({ pendingId: "p_1", badge: "gold", manifest })?.badge).toBe("unsigned");
  });
  it("refuses a bad id or pending id, and drops bad hosts and slots whose hosts aren't in net", () => {
    expect(pluginPendingOf({ pendingId: "../x", manifest })).toBeUndefined();
    expect(pluginPendingOf({ pendingId: "p", manifest: { ...manifest, id: "Bad Id" } })).toBeUndefined();
    const p = pluginPendingOf({ pendingId: "p", manifest: { ...manifest, net: ["api.acme.example", "http://x", "localhost"], secrets: [...manifest.secrets!, { name: "X", label: "x", hosts: ["other.example"] }] } });
    expect(p?.manifest.net).toEqual(["api.acme.example"]);
    expect(p?.manifest.secrets?.map((x) => x.name)).toEqual(["ACME_TOKEN"]);
  });
  it("keeps a §2 URL slot (url: true, no hosts) and drops one that also lists hosts or has another url [automapal-orcie-be]", () => {
    const secrets = [{ name: "HOOK_URL", label: "Webhook URL", url: true }, { name: "BAD_A", label: "a", url: true, hosts: ["api.acme.example"] }, { name: "BAD_B", label: "b", url: "yes" }];
    const p = pluginPendingOf({ pendingId: "p", manifest: { ...manifest, secrets } });
    expect(p?.manifest.secrets).toEqual([{ name: "HOOK_URL", label: "Webhook URL", url: true }]);
  });
});

function setUp(over: Partial<Record<keyof Api, unknown>> = {}) {
  const api = {
    plugins: vi.fn(async () => ({ docker: true, plugins: [] })),
    uploadPlugin: vi.fn(async () => pending()),
    approvePlugin: vi.fn(async () => undefined),
    cancelPluginUpload: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api;
  const onSignedOut = vi.fn();
  render(<PluginInstall api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={() => undefined} />);
  return { api, onSignedOut };
}
async function toForm() {
  fireEvent.click(await screen.findByTestId("plugins-install"));
  const file = screen.getByTestId("plugins-install-file");
  expect(file).toHaveFocus();
  fireEvent.change(file, { target: { files: [new File(["x"], "acme.orcieplugin")] } });
  await act(async () => { fireEvent.click(screen.getByTestId("plugins-install-check")); });
}
const grantBox = (k: string) => document.querySelector<HTMLInputElement>(`[data-grant="${k}"]`)!;

describe("#1440 PluginInstall", () => {
  it("shows nothing when the server has no plugin host", async () => {
    const { api } = setUp({ plugins: vi.fn(async () => { throw new ApiError(404); }) });
    await act(async () => { await Promise.resolve(); });
    expect(api.plugins).toHaveBeenCalled();
    expect(screen.queryByTestId("plugins-install")).toBeNull();
  });

  it("without Docker the button is off and says why", async () => {
    setUp({ plugins: vi.fn(async () => ({ docker: false, plugins: [] })) });
    const b = await screen.findByTestId("plugins-install");
    expect(b).toHaveAttribute("aria-disabled", "true");
    expect(b).toHaveAccessibleDescription(/Plugins need Docker/);
    fireEvent.click(b);
    expect(screen.queryByTestId("plugins-install-card")).toBeNull();
  });

  it("builds the form from the manifest: plugin text stays text, and everything starts ticked", async () => {
    setUp();
    await toForm();
    const form = screen.getByTestId("plugins-approve");
    expect(form).toHaveAccessibleName("Approve Acme {name} Chat 1.2.0 Verified");
    expect(screen.getByText("Reviewed by the Orcie team. This says nothing about the vendor.")).toBeInTheDocument();
    expect(form).toHaveTextContent("Receive web requests at /plugins/acme-chat/hook/events");
    expect(form).toHaveTextContent("Keep Files key (ACME_FILES) and send it only to api.acme.example, files.acme.example");
    expect([...form.querySelectorAll<HTMLInputElement>("[data-testid=plugins-grant]")].every((c) => c.checked)).toBe(true);
    expect(screen.getAllByTestId("plugins-secret-input")).toHaveLength(2);
    expect(form.querySelector("input")).toHaveFocus();
    expect(screen.queryByTestId("plugins-approve-unsigned")).toBeNull();
  });

  it("a §2 URL slot says the owner's URL gives the host, and unticking a host leaves it alone [automapal-orcie-be]", async () => {
    const m: PluginManifest = { ...manifest, secrets: [...manifest.secrets!, { name: "HOOK_URL", label: "Webhook URL", url: true }] };
    setUp({ uploadPlugin: vi.fn(async () => pending("verified", m)) });
    await toForm();
    expect(screen.getByTestId("plugins-approve")).toHaveTextContent("Keep Webhook URL (HOOK_URL): a web address you enter, sent only to that address's own host");
    expect(screen.getAllByTestId("plugins-secret-input")).toHaveLength(3);
    const s = setGrant(m, initialGrants(m), netKey("api.acme.example"), false);
    expect(s.on.has(secretKey("HOOK_URL"))).toBe(true);
    expect(toGrants(m, s).secrets).toEqual(["HOOK_URL"]);
  });

  it("unticking a host unticks its slot with a note, and sends only what stays ticked, with the typed values, then clears them", async () => {
    const { api } = setUp();
    await toForm();
    fireEvent.click(grantBox(netKey("files.acme.example")));
    expect(grantBox(secretKey("ACME_FILES")).checked).toBe(false);
    expect(grantBox(secretKey("ACME_FILES"))).toHaveAccessibleDescription("Unticked because it needs files.acme.example.");
    expect(document.querySelector("[data-secret=ACME_FILES]")).toBeNull();
    fireEvent.click(grantBox(PEOPLE_LINK));
    expect(screen.getByTestId("plugins-people-off")).toHaveTextContent("sign-in with this plugin will be refused");
    const token = document.querySelector<HTMLInputElement>("[data-secret=ACME_TOKEN]")!;
    fireEvent.change(token, { target: { value: CANARY } });
    await act(async () => { fireEvent.click(screen.getByTestId("plugins-approve-submit")); });
    const [id, a] = (api.approvePlugin as ReturnType<typeof vi.fn>).mock.calls[0] as [string, PluginApproval];
    expect(id).toBe("acme-chat");
    expect(a).toEqual({ pendingId: "p_1", grants: { ports: manifest.ports, net: ["api.acme.example"], secrets: ["ACME_TOKEN"], people: [] }, secrets: { ACME_TOKEN: CANARY } });
    expect(token.value).toBe("");
    const note = screen.getByTestId("plugins-note");
    expect(note).toHaveTextContent("Acme {name} Chat is installed and starting.");
    expect(note).toHaveFocus();
    expect(document.body.innerHTML).not.toContain(CANARY);
  });

  it("an unsigned plugin needs the tick before Approve works, and then sends acceptUnsigned", async () => {
    const { api } = setUp({ uploadPlugin: vi.fn(async () => pending("unsigned")) });
    await toForm();
    const submit = screen.getByTestId("plugins-approve-submit");
    const tick = screen.getByTestId("plugins-approve-unsigned");
    expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(submit).toHaveAccessibleDescription("I understand this plugin is unverified and unsigned");
    await act(async () => { fireEvent.click(submit); });
    expect(api.approvePlugin).not.toHaveBeenCalled();
    expect(tick).toHaveFocus();
    fireEvent.click(tick);
    expect(submit).toHaveAttribute("aria-disabled", "false");
    await act(async () => { fireEvent.click(submit); });
    expect((api.approvePlugin as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toMatchObject({ acceptUnsigned: true });
  });

  it.each([
    ["bad_manifest", new PluginRefusedError(400, "bad_manifest", "net[0]"), "The plugin's manifest is invalid (net[0])."],
    ["api_mismatch", new PluginRefusedError(400, "api_mismatch", undefined, "^2"), "This plugin needs a different Orcie version (^2)."],
    ["id_taken", new PluginRefusedError(409, "id_taken"), "A plugin with this id is already installed. Use Update instead."],
    ["too_big_file", new PluginRefusedError(413, "too_big_file"), "This file is too big to be a plugin."],
    ["unknown", new ApiError(500, "boom"), "The plugin couldn't be installed. Try again."],
  ])("a %s refusal says why in core's words, focused and tied to Check", async (_c, err, text) => {
    setUp({ uploadPlugin: vi.fn(async () => { throw err; }) });
    await toForm();
    const alert = screen.getByTestId("plugins-install-error");
    expect(alert).toHaveTextContent(text);
    expect(alert).toHaveFocus();
    expect(screen.getByTestId("plugins-install-check")).toHaveAttribute("aria-describedby", alert.id);
  });

  it("a 2FA refusal offers to set it up", async () => {
    setUp({ uploadPlugin: vi.fn(async () => { throw new ApiError(403, "2fa_required"); }) });
    await toForm();
    expect(screen.getByTestId("plugins-needs2fa")).toHaveTextContent("needs two-step sign-in");
    expect(screen.getByRole("button", { name: "Set up two-step" })).toBeInTheDocument();
  });

  it("an expired upload goes back to the file with a note; Cancel and Escape drop the upload and return to the button", async () => {
    const { api } = setUp({ approvePlugin: vi.fn(async () => { throw new ApiError(410, "gone"); }) });
    await toForm();
    await act(async () => { fireEvent.click(screen.getByTestId("plugins-approve-submit")); });
    expect(screen.getByTestId("plugins-install-error")).toHaveTextContent("This upload expired after 30 minutes.");
    expect(screen.getByTestId("plugins-install-file")).toHaveFocus();
    fireEvent.change(screen.getByTestId("plugins-install-file"), { target: { files: [new File(["x"], "acme.orcieplugin")] } });
    await act(async () => { fireEvent.click(screen.getByTestId("plugins-install-check")); });
    fireEvent.keyDown(screen.getByTestId("plugins-approve"), { key: "Escape" });
    expect(api.cancelPluginUpload).toHaveBeenCalledWith("p_1");
    expect(screen.queryByTestId("plugins-approve")).toBeNull();
    expect(screen.getByTestId("plugins-install")).toHaveFocus();
  });

  it("a press while Check runs sends one upload", async () => {
    let done!: (p: PluginPending) => void;
    const up = vi.fn(() => new Promise<PluginPending>((r) => { done = r; }));
    setUp({ uploadPlugin: up });
    fireEvent.click(await screen.findByTestId("plugins-install"));
    fireEvent.change(screen.getByTestId("plugins-install-file"), { target: { files: [new File(["x"], "a.orcieplugin")] } });
    act(() => { fireEvent.click(screen.getByTestId("plugins-install-check")); });
    act(() => { fireEvent.click(screen.getByTestId("plugins-install-check")); });
    expect(up).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("plugins-install-check")).toHaveAttribute("aria-disabled", "true");
    await act(async () => { done(pending()); });
    expect(screen.getByTestId("plugins-approve")).toBeInTheDocument();
  });
});
