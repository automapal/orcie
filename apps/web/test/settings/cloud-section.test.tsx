// C0 on the page: Settings → Automapal cloud. Hidden unless this build offers it; Connect gives an approve link (https only),
// the page follows until connected, says so when the approval lapses, and turns server refusals into words.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection, LINK_TEXT } from "../../src/CloudSection";
import { ApiError, safeHttpsUrl, type CloudClaim, type CloudStatus } from "../../src/api";
import { NAME_DOMAIN } from "../../src/contract";

const APPROVE = "https://orcie.automapal.com/approve/r1";
function fake(states: CloudStatus[], register: (name?: string) => Promise<string> = async () => APPROVE, claim: (name: string) => Promise<CloudClaim> = async () => ({ state: "pending", approveUrl: NAME_APPROVE })) {
  let i = 0;
  return { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(register), cloudClaimName: vi.fn(claim) };
}
/** The address follows the contract's suffix (user.orcie.automapal.com once backend's change lands), never a hard-coded host. */
const ADDR = `https://ann.${NAME_DOMAIN}`;
const NAME_APPROVE = "https://orcie.automapal.com/approve/n1";
/** C1: Connect is off until a name is typed that passes the early check. */
async function typeName(name = "ann", id = "cloud-name") { fireEvent.change(await screen.findByTestId(id), { target: { value: name } }); }

describe("Settings: Automapal cloud", () => {
  it("shows nothing when this Orcie doesn't offer the cloud", async () => {
    const api = fake([{ offered: false, registered: false, signInReady: false }]);
    const { container } = render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(api.cloudStatus).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("Connect shows the approve link, then the page follows until connected", async () => {
    const api = fake([
      { offered: true, registered: false, signInReady: false },
      { offered: true, registered: false, signInReady: false, approveUrl: APPROVE },
      { offered: true, registered: true, signInReady: true, instanceId: "inst_1" },
    ]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    const link = await screen.findByTestId("cloud-approve");
    expect(link).toHaveAttribute("href", APPROVE);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(await screen.findByTestId("cloud-connected")).toHaveTextContent("Connected. You can sign in from anywhere with that account");
  });

  it("says so when the approval lapses without a connection", async () => {
    const api = fake([
      { offered: true, registered: false, signInReady: false },
      { offered: true, registered: false, signInReady: false },
    ]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-expired")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-connect")).toBeEnabled();
  });

  it("D110: a refused Connect says why from the server's code, in the page's own words; unknown codes get the generic line", async () => {
    const api = fake([{ offered: true, registered: false, signInReady: false, connectError: "google_account_is_member" }]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect-error")).toHaveTextContent("That Google account is a member of this Orcie. Remove it in People first");
    expect(screen.queryByTestId("cloud-expired")).toBeNull();
    expect(screen.getByTestId("cloud-connect")).toBeEnabled();
    cleanup();
    render(<CloudSection api={fake([{ offered: true, registered: false, signInReady: false, connectError: "something_new" }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect-error")).toHaveTextContent("Connecting didn't finish. Press Connect to try again.");
  });
  it("D110: the status keeps connectError only as a plain code", async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    const { Api } = await import("../../src/api");
    let body: unknown = { offered: true, registered: false, connectError: "request_expired" };
    const api = new Api({ fetch: vi.fn(async () => json(body)) as unknown as typeof fetch });
    expect((await api.cloudStatus()).connectError).toBe("request_expired");
    body = { offered: true, registered: false, connectError: "<b>Pwned</b>" };
    expect((await api.cloudStatus()).connectError).toBeUndefined();
  });
  it("D94: a stray 2fa_required on Connect is not worded as a two-step prompt", async () => {
    const api = fake([{ offered: true, registered: false, signInReady: false }], async () => { throw new ApiError(403, "2fa_required"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect((await screen.findByTestId("cloud-error")).textContent).not.toMatch(/two-step/i);
    expect(screen.queryByTestId("cloud-2fa")).toBeNull();
  });

  it("D99: link first. No name field until linked; the button signs in with Google, and the register call carries no name", async () => {
    const api = fake([{ offered: true, registered: false, signInReady: false }]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const go = await screen.findByTestId("cloud-connect");
    expect(go).toHaveTextContent(LINK_TEXT);
    expect(go).toBeEnabled();
    expect(screen.queryByTestId("cloud-connect-name")).toBeNull();
    expect(screen.queryByTestId("cloud-name")).toBeNull();
    fireEvent.click(go);
    await waitFor(() => expect(api.cloudRegister).toHaveBeenCalledWith());
    expect(await screen.findByTestId("cloud-waiting")).not.toHaveTextContent("claimed right after");
  });

  it("D99: once linked, the section says which Google account, masked, and offers the name field with Claim name", async () => {
    const api = fake([{ offered: true, registered: true, signInReady: true, nameState: "none" }]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} account="ann@example.com" />);
    expect(await screen.findByTestId("cloud-linked")).toHaveTextContent("Linked to a\u2022\u2022\u2022@example.com");
    expect(screen.getByTestId("cloud-linked")).not.toHaveTextContent("ann@");
    expect(screen.getByTestId("cloud-name")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-name-claim")).toHaveTextContent("Claim name");
  });

  it("D84 step 3 [automapal-orcie-be]: Show full address reveals the whole account beside the masked line, and Hide masks it again", async () => {
    const api = fake([{ offered: true, registered: true, signInReady: true, nameState: "none" }]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} account="ann@example.com" />);
    const show = await screen.findByTestId("cloud-linked-show");
    expect(show).toHaveTextContent("Show full address");
    expect(show).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(show);
    expect(screen.getByTestId("cloud-linked")).toHaveTextContent("Linked to ann@example.com");
    expect(show).toHaveTextContent("Hide full address");
    expect(show).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(show);
    expect(screen.getByTestId("cloud-linked")).not.toHaveTextContent("ann@");
  });

  it("D99: a first name answered active shows the address only after GET /api/cloud says so; refused says why; no Google step", async () => {
    const base = { offered: true, registered: true, signInReady: true } as const;
    const api = fake([{ ...base, nameState: "none" }, { ...base, nameState: "active", name: "ann", address: ADDR, tunnel: "on" }], undefined, async () => ({ state: "active" }));
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("ann");
    expect(screen.queryByTestId("cloud-address")).toBeNull();
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    expect(await screen.findByTestId("cloud-address")).toHaveAttribute("href", ADDR);
    expect(api.cloudStatus).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("cloud-name-approve")).toBeNull();
    expect(api.cloudRegister).not.toHaveBeenCalled();
    cleanup();
    const api2 = fake([{ ...base, nameState: "none" }], undefined, async () => ({ state: "refused", code: "name_taken" }));
    render(<CloudSection api={api2} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("ann");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("That name is taken. Pick another.");
    expect(screen.queryByTestId("cloud-address")).toBeNull();
  });

  it("D99: a claim answered 2fa_required leaves no refusal on screen (the two-step screen takes over) and keeps the name typed", async () => {
    const base = { offered: true, registered: true, signInReady: true } as const;
    const api = fake([{ ...base, nameState: "none" }], undefined, async () => { throw new ApiError(403, "2fa_required"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("ann");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    await waitFor(() => expect(api.cloudClaimName).toHaveBeenCalledWith("ann"));
    await waitFor(() => expect(screen.getByTestId("cloud-name-claim")).toBeEnabled());
    expect(screen.queryByTestId("cloud-error")).toBeNull();
    expect(screen.getByTestId("cloud-name")).toHaveValue("ann");
  });

  it("D99 (lead): the address shows whenever the server sends one; a pending rename waits under it, a refused one says why", async () => {
    const base = { offered: true, registered: true, signInReady: true, tunnel: "on" } as const;
    // Pending rename: the old, still-working address stays, with "Waiting for approval: {new name}" under it.
    render(<CloudSection api={fake([{ ...base, name: "ann", address: ADDR, nameState: "pending", pendingName: "bob", nameApproveUrl: NAME_APPROVE }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-address")).toHaveAttribute("href", ADDR);
    expect(screen.getByTestId("cloud-rename-waiting")).toHaveTextContent("Waiting for approval: bob");
    expect(screen.getByTestId("cloud-name-approve")).toHaveAttribute("href", NAME_APPROVE);
    expect(screen.queryByTestId("cloud-name-pick")).toBeNull();
    cleanup();
    // A server that doesn't send the new name: the plain line, and the address still shows.
    render(<CloudSection api={fake([{ ...base, name: "ann", address: ADDR, nameState: "pending" }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-rename-waiting")).toHaveTextContent(/^Rename waiting for approval\.$/);
    expect(screen.getByTestId("cloud-address")).toHaveAttribute("href", ADDR);
    cleanup();
    // Refused rename: the old address stays, and the refusal says why.
    render(<CloudSection api={fake([{ ...base, name: "ann", address: ADDR, nameState: "refused", nameError: "name_taken" }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-address")).toHaveAttribute("href", ADDR);
    expect(screen.getByTestId("cloud-name-refused")).toHaveTextContent("That name is taken. Pick another.");
    cleanup();
    // Refused with no address sent (a first claim refused, or after name_lost): no address, the name field instead.
    render(<CloudSection api={fake([{ ...base, nameState: "refused", nameError: "name_taken" }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-name-pick")).toBeInTheDocument();
    expect(screen.queryByTestId("cloud-address")).toBeNull();
    expect(screen.queryByTestId("cloud-address-block")).toBeNull();
  });

  it("connected without a name: pick one, claim it, approve it at the cloud, then the address with Copy and the tunnel state", async () => {
    const base = { offered: true, registered: true, signInReady: true, instanceId: "inst_1" } as const;
    const api = fake([
      { ...base, nameState: "none", tunnel: "off" },
      { ...base, nameState: "pending", pendingName: "ann", nameApproveUrl: NAME_APPROVE, tunnel: "off" },
      { ...base, nameState: "active", name: "ann", address: ADDR, tunnel: "connecting" },
      { ...base, nameState: "active", name: "ann", address: ADDR, tunnel: "on" },
    ]);
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    await typeName("ann", "cloud-name");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    await waitFor(() => expect(api.cloudClaimName).toHaveBeenCalledWith("ann"));
    expect(await screen.findByTestId("cloud-name-approve")).toHaveAttribute("href", NAME_APPROVE);
    const link = await screen.findByTestId("cloud-address");
    expect(link).toHaveAttribute("href", ADDR);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await waitFor(() => expect(screen.getByTestId("cloud-tunnel")).toHaveTextContent("Connected to the cloud relay."));
    fireEvent.click(screen.getByTestId("cloud-address-copy"));
    await waitFor(() => expect(write).toHaveBeenCalledWith(ADDR));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("a refused name says why in words and the owner picks another right there, never redoing Connect", async () => {
    const base = { offered: true, registered: true, signInReady: true } as const;
    const api = fake([{ ...base, nameState: "refused", nameError: "name_taken" }], undefined, async () => { throw new ApiError(409, "name_held"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-name-refused")).toHaveTextContent("That name is taken. Pick another.");
    expect(screen.queryByTestId("cloud-connect")).toBeNull();
    await typeName("bob", "cloud-name");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("held for its owner for 30 days");
    expect(api.cloudRegister).not.toHaveBeenCalled();
  });

  it("the address is a link only when it is exactly the name under the cloud's domain", async () => {
    const { Api } = await import("../../src/api");
    const answer = (o: Record<string, unknown>) => {
      const a = new Api();
      (a as unknown as { call: () => Promise<unknown> }).call = async () => ({ offered: true, registered: true, ...o });
      return a.cloudStatus();
    };
    expect((await answer({ nameState: "active", name: "ann", address: ADDR })).address).toBe(ADDR);
    expect((await answer({ nameState: "active", name: "ann", address: "https://evil.example" })).address).toBeUndefined();
    expect((await answer({ nameState: "active", name: "<b>x</b>", address: "https://x" })).name).toBeUndefined();
    expect((await answer({ nameState: "weird", nameApproveUrl: "javascript:alert(1)" })).nameApproveUrl).toBeUndefined();
  });

  it("the approve steps show the start of this Orcie's key in groups of four, to compare with the cloud's page", async () => {
    const api = fake([
      { offered: true, registered: false, signInReady: false, keyPrefix: "UTJtsqwK" },
      { offered: true, registered: false, signInReady: false, keyPrefix: "UTJtsqwK", approveUrl: APPROVE },
    ]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-key")).toHaveTextContent("This Orcie's key begins with UTJt sqwK. Approve only if the cloud's page shows the same.");
    const { Api } = await import("../../src/api");
    const answer = async (keyPrefix: unknown) => { const a = new Api(); (a as unknown as { call: () => Promise<unknown> }).call = async () => ({ offered: true, keyPrefix }); return (await a.cloudStatus()).keyPrefix; };
    expect(await answer("UTJtsqwKAbCd-_12")).toBe("UTJtsqwKAbCd-_12");
    for (const bad of ["UTJtsqw", "UTJtsqwKA", "UTJt sqwK", "<b>xx</b>", 5]) expect(await answer(bad)).toBeUndefined();
  });

  it("approve links only ever point at the Automapal cloud's own host", async () => {
    const { cloudUrl } = await import("../../src/api");
    expect(cloudUrl(APPROVE)).toBe(APPROVE);
    for (const bad of ["https://orcie.automapal.com.evil.example/approve", "https://evil.example/approve", `https://ann.${NAME_DOMAIN}/approve`, "http://orcie.automapal.com/approve"]) expect(cloudUrl(bad)).toBeUndefined();
  });

  it("a tunnel that doesn't come up is asked about every 3 s for a minute, then every 30 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const api = fake([{ offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "off" }]);
      render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={3000} />);
      for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
      const at = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); });
      // Step a second at a time: each poll schedules the next only after its answer lands.
      for (let n = 0; n < 60; n++) await at(1_000);
      const inFirstMinute = api.cloudStatus.mock.calls.length;
      expect(inFirstMinute).toBeGreaterThanOrEqual(15);
      for (let n = 0; n < 60; n++) await at(1_000);
      expect(api.cloudStatus.mock.calls.length - inFirstMinute).toBeLessThanOrEqual(3);
    } finally { vi.useRealTimers(); }
  });

  it("an approve address is a link only when it is plain https", () => {
    expect(safeHttpsUrl(APPROVE)).toBe(APPROVE);
    for (const bad of ["javascript:alert(1)", "http://orcie.automapal.com/a", "data:text/html,x", "https://u:p@evil.example/", "//evil.example", 5, undefined]) expect(safeHttpsUrl(bad)).toBeUndefined();
  });
});

describe("Settings: Automapal cloud, Disconnect", () => {
  const ACTIVE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" };
  const OFF: CloudStatus = { offered: true, registered: false, signInReady: false };
  it("D99: 'Unlink this Orcie' on the button and in its confirm, asked first; then says the address no longer works", async () => {
    const api = { ...fake([ACTIVE, OFF]), cloudDisconnect: vi.fn(async () => ({ cloud: "deleted" as const })) };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-disconnect")).toHaveTextContent("Unlink this Orcie…");
    fireEvent.click(screen.getByTestId("cloud-disconnect"));
    const box = screen.getByTestId("cloud-disconnect-confirm");
    expect(box).toHaveAccessibleName("Unlink this Orcie from the Automapal cloud");
    expect(box.querySelector("b")).toHaveTextContent(/^Unlink this Orcie\?$/);
    expect(box).toHaveTextContent("Your public address stops working, and your name is held for this Google account under the usual rules.");
    expect(box).not.toHaveTextContent(/Disconnect/);
    expect(screen.getByTestId("cloud-disconnect-yes")).toHaveTextContent("Unlink this Orcie");
    expect(api.cloudDisconnect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    expect(await screen.findByTestId("cloud-disconnected")).toHaveTextContent("Unlinked. Your public address no longer works");
    expect(api.cloudDisconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("cloud-connect")).toBeInTheDocument();
  });
  it("D99 in zh-CN: the button and its confirm say 解除关联这个 Orcie (Author: automapal-orcie-fe-2)", async () => {
    const { setLocale } = await import("../../src/i18n");
    act(() => setLocale("zh-CN"));
    try {
      const api = { ...fake([ACTIVE]), cloudDisconnect: vi.fn(async () => ({ cloud: "deleted" as const })) };
      render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
      expect(await screen.findByTestId("cloud-disconnect")).toHaveTextContent("解除关联这个 Orcie…");
      fireEvent.click(screen.getByTestId("cloud-disconnect"));
      const box = screen.getByTestId("cloud-disconnect-confirm");
      expect(box).toHaveTextContent("要解除关联这个 Orcie 吗？你的公开地址会停止工作，你的名称会按照通常的规则为这个 Google 账号保留。");
      expect(box).not.toHaveTextContent(/断开/);
      expect(screen.getByTestId("cloud-disconnect-yes")).toHaveTextContent("解除关联这个 Orcie");
    } finally { act(() => setLocale("en")); localStorage.clear(); }
  });
  it("Cancel leaves everything as it was", async () => {
    const api = { ...fake([ACTIVE]), cloudDisconnect: vi.fn(async () => ({ cloud: "deleted" as const })) };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-cancel"));
    expect(screen.queryByTestId("cloud-disconnect-confirm")).toBeNull();
    expect(screen.getByTestId("cloud-address")).toBeInTheDocument();
    expect(api.cloudDisconnect).not.toHaveBeenCalled();
  });
  it("pending: says it's cut off here and the cloud is still being told, with the reason in words", async () => {
    const api = { ...fake([ACTIVE, { ...OFF, disconnectPending: true, disconnectReason: "request_expired" }]), cloudDisconnect: vi.fn(async () => ({ cloud: "pending" as const, reason: "request_expired" as const })) };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    const note = await screen.findByTestId("cloud-disconnect-pending");
    expect(note).toHaveTextContent("Unlinked on this computer: your public address no longer reaches it");
    expect(note).toHaveTextContent("clock is more than 5 minutes off");
  });
  it("D94: Unlink refused with a stray 2fa_required isn't a two-step prompt; Connect while the cloud is still being told explains the wait", async () => {
    const { ApiError } = await import("../../src/api");
    const api = { ...fake([ACTIVE]), cloudDisconnect: vi.fn(async () => { throw new ApiError(403, "2fa_required"); }) };
    const { unmount } = render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    expect((await screen.findByTestId("cloud-error")).textContent).not.toMatch(/two-step/i);
    expect(screen.queryByTestId("cloud-2fa")).toBeNull();
    unmount();
    const api2 = fake([{ ...OFF, disconnectPending: true, disconnectReason: "cloud_not_updated" }], async () => { throw new ApiError(409, "disconnect_pending"); });
    render(<CloudSection api={api2} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-disconnect-pending")).toHaveTextContent("doesn't take unlinks yet");
    fireEvent.click(screen.getByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("still telling the cloud about the last unlink");
  });
  it("the status keeps only known reasons, and the call sends DELETE /api/cloud", async () => {
    const { Api } = await import("../../src/api");
    const a = new Api();
    const call = vi.fn(async (m: string) => (m === "DELETE" ? { disconnected: true, cloud: "pending", reason: "<b>x</b>" } : { offered: true, disconnectPending: true, disconnectReason: "nope" }));
    (a as unknown as { call: typeof call }).call = call;
    expect(await a.cloudDisconnect()).toEqual({ cloud: "pending" });
    expect(call).toHaveBeenCalledWith("DELETE", "/api/cloud");
    const st = await a.cloudStatus();
    expect(st.disconnectPending).toBe(true);
    expect(st).not.toHaveProperty("disconnectReason");
  });
});

describe("D94 inline name check (as the name is typed)", () => {
  // D99: the name field exists only once linked, so the check runs there.
  const status: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "none" };
  it("a name the cloud says isn't free can't be sent: Connect is off and the reason shows as an error, until the name changes", async () => {
    const nameAvailability = vi.fn(async (n: string) => (n === "free1" ? { available: true as const } : { available: false as const, reason: "taken" as const }));
    render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("taken1");
    await waitFor(() => expect(screen.getByTestId("cloud-name-hint")).toHaveTextContent("That name is taken."));
    expect(screen.getByTestId("cloud-name-hint")).toHaveClass("error");
    expect(screen.getByTestId("cloud-name-claim")).toBeDisabled();
    await typeName("free1");
    await waitFor(() => expect(screen.getByTestId("cloud-name-hint")).toHaveTextContent("That name is free."));
    expect(screen.getByTestId("cloud-name-hint")).not.toHaveClass("error");
    expect(screen.getByTestId("cloud-name-claim")).toBeEnabled();
  });
  it("a late 'not free' answer for an earlier name doesn't hold back the name now in the field", async () => {
    let release: (v: unknown) => void = () => undefined;
    const nameAvailability = vi.fn((n: string) => (n === "old1" ? new Promise((r) => { release = r; }) : new Promise(() => undefined)) as never);
    render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("old1");
    await waitFor(() => expect(nameAvailability).toHaveBeenCalledWith("old1"));
    await typeName("new1");
    await act(async () => { release({ available: false, reason: "taken" }); });
    expect(screen.getByTestId("cloud-name-claim")).toBeEnabled();
    expect(screen.getByTestId("cloud-name-hint")).not.toHaveTextContent("taken");
  });
  it("a 'taken' answer that already arrived doesn't keep Connect off once the name is edited and the new answer is slow", async () => {
    const nameAvailability = vi.fn((n: string) => (n === "taken1" ? Promise.resolve({ available: false, reason: "taken" }) : new Promise(() => undefined)) as never);
    render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("taken1");
    await waitFor(() => expect(screen.getByTestId("cloud-name-claim")).toBeDisabled());
    await typeName("new1");
    expect(screen.getByTestId("cloud-name-claim")).toBeEnabled();
    expect(screen.getByTestId("cloud-name-hint")).not.toHaveTextContent("taken");
  });
  it("when the check fails or gives no answer, Connect stays on and the server decides", async () => {
    for (const fails of [async () => { throw new Error("rate_limited"); }, async () => undefined]) {
      const nameAvailability = vi.fn(fails);
      const { unmount } = render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
      await typeName("ann1");
      await waitFor(() => expect(nameAvailability).toHaveBeenCalledWith("ann1"));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByTestId("cloud-name-claim")).toBeEnabled();
      unmount();
    }
  });
  it("the name claim after connecting is held back the same way", async () => {
    const nameAvailability = vi.fn(async () => ({ available: false as const, reason: "held" as const }));
    render(<CloudSection api={{ ...fake([{ offered: true, registered: true, signInReady: true, nameState: "none" } as CloudStatus]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("held1", "cloud-name");
    await waitFor(() => expect(screen.getByTestId("cloud-name-hint")).toHaveTextContent("held for its owner"));
    expect(screen.getByTestId("cloud-name-claim")).toBeDisabled();
  });
  it("shows each reason in words, and 'free' when it is free, after the typing pause", async () => {
    const answers: Record<string, unknown> = { taken1: { available: false, reason: "taken" }, held1: { available: false, reason: "held" }, resv1: { available: false, reason: "reserved" }, bad1: { available: false, reason: "invalid" }, free1: { available: true } };
    const nameAvailability = vi.fn(async (n: string) => answers[n] as never);
    render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    const hint = () => screen.getByTestId("cloud-name-hint");
    for (const [n, text] of [["taken1", "That name is taken."], ["held1", "That name was released recently and is held for its owner."], ["resv1", "That name is reserved."], ["bad1", "Use lowercase letters, digits and hyphens."], ["free1", "That name is free."]] as const) {
      await typeName(n);
      await waitFor(() => expect(hint()).toHaveTextContent(text));
    }
  });
  it("asks once per pause, not on every key, and never for a name that fails the early check", async () => {
    vi.useFakeTimers();
    try {
      const nameAvailability = vi.fn(async () => ({ available: true as const }));
      render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      for (const n of ["a", "an", "ann", "anna"]) { fireEvent.change(screen.getByTestId("cloud-name"), { target: { value: n } }); await act(async () => { await vi.advanceTimersByTimeAsync(100); }); }
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(nameAvailability).toHaveBeenCalledTimes(1);
      expect(nameAvailability).toHaveBeenCalledWith("anna");
      fireEvent.change(screen.getByTestId("cloud-name"), { target: { value: "a b" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(nameAvailability).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("a late answer for an older name is not shown for the new one", async () => {
    let release: (v: unknown) => void = () => undefined;
    const nameAvailability = vi.fn((n: string) => (n === "old1" ? new Promise((r) => { release = r; }) : Promise.resolve({ available: true })) as never);
    render(<CloudSection api={{ ...fake([status]), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    await typeName("old1");
    await waitFor(() => expect(nameAvailability).toHaveBeenCalledWith("old1"));
    await typeName("new1");
    await waitFor(() => expect(screen.getByTestId("cloud-name-hint")).toHaveTextContent("That name is free."));
    await act(async () => { release({ available: false, reason: "taken" }); });
    expect(screen.getByTestId("cloud-name-hint")).not.toHaveTextContent("taken");
  });
});

describe("D97 (b): the cloud could read or change public-address traffic", () => {
  const LINE = "Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.";
  it("says so on the connect step and once connected, word for word", async () => {
    const { unmount } = render(<CloudSection api={fake([{ offered: true, registered: false, signInReady: false }])} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-trust")).toHaveTextContent(LINE);
    unmount();
    render(<CloudSection api={fake([{ offered: true, registered: true, signInReady: true, nameState: "active", name: "ada" } as CloudStatus])} onSignedOut={() => undefined} pollMs={0} />);
    await screen.findByTestId("cloud-connected");
    expect(screen.getByTestId("cloud-trust")).toHaveTextContent(LINE);
  });
});

describe("the cloud address wraps at a dot on a phone", () => {
  it("puts a break chance before each dot and keeps the text and link the same", async () => {
    render(<CloudSection api={fake([{ offered: true, registered: true, signInReady: true, nameState: "active", name: "qa-cloud" } as CloudStatus])} onSignedOut={() => undefined} pollMs={0} />);
    const a = await screen.findByTestId("cloud-address");
    expect(a.textContent).toBe(`https://qa-cloud.${NAME_DOMAIN}`);
    expect(a.querySelectorAll("wbr").length).toBe(`qa-cloud.${NAME_DOMAIN}`.split(".").length - 1);
    const first = a.querySelector("wbr")!;
    expect(first.previousSibling?.textContent).toBe("https://qa-cloud");
    expect(first.nextSibling?.textContent).toBe(".user");
  });
  it("#388/#670: the cloud-address button shows hidden, exposes through the API, and says a refusal from the cloud side", async () => {
    const base = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" } as const;
    const set = vi.fn(async (_on: boolean) => true);
    const api = { ...fake([{ ...base, cloudAccess: false }, { ...base, cloudAccess: true }]), cloudSetAccess: set };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const btn = await screen.findByTestId("cloud-access");
    expect(btn).toHaveTextContent("Expose it to the cloud");
    expect(screen.getByTestId("cloud-access-row")).toHaveAttribute("data-state", "hidden");
    expect(screen.getByTestId("cloud-access-hint")).toHaveTextContent("Hidden: the address shows one plain page and nothing else.");
    // The tunnel is up, but a hidden Orcie must never read as reachable (#670).
    expect(screen.getByTestId("cloud-tunnel")).not.toHaveTextContent(/reachable/i);
    fireEvent.click(btn);
    await waitFor(() => expect(set).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveTextContent("Hide it from the cloud"));
    expect(screen.getByTestId("cloud-access-hint")).toHaveTextContent("Exposed: reachable at this address from anywhere.");
    cleanup();
    const api2 = { ...fake([{ ...base, cloudAccess: true }]), cloudSetAccess: vi.fn(async () => { throw new ApiError(403, "local_only"); }) };
    render(<CloudSection api={api2} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-access"));
    expect(await screen.findByTestId("cloud-error")).toBeInTheDocument();
  });
  it("#858: cloud-access keeps focus while it saves, and a second press then is ignored [automapal-orcie-fe-2]", async () => {
    const base = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" } as const;
    let done: (v: boolean) => void = () => undefined;
    const set = vi.fn((_on: boolean) => new Promise<boolean>((r) => { done = r; }));
    const api = { ...fake([{ ...base, cloudAccess: false }, { ...base, cloudAccess: true }]), cloudSetAccess: set };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const btn = await screen.findByTestId("cloud-access");
    btn.focus();
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute("aria-disabled", "true"));
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveFocus();
    fireEvent.click(btn);
    expect(set).toHaveBeenCalledTimes(1);
    await act(async () => { done(true); });
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveTextContent("Hide it from the cloud"));
    expect(screen.getByTestId("cloud-access")).toHaveFocus();
    expect(screen.getByTestId("cloud-access")).not.toHaveAttribute("aria-disabled", "true");
  });
  it("#858: cloud-access is ignored while an unlink is in flight [automapal-orcie-fe-2]", async () => {
    const base = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on", cloudAccess: false } as const;
    let done: (v: { cloud: "deleted" }) => void = () => undefined;
    const set = vi.fn(async (_on: boolean) => true);
    const api = { ...fake([base]), cloudSetAccess: set, cloudDisconnect: vi.fn(() => new Promise<{ cloud: "deleted" }>((r) => { done = r; })) };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByTestId("cloud-access"));
    expect(set).not.toHaveBeenCalled();
    await act(async () => { done({ cloud: "deleted" }); });
  });
});
