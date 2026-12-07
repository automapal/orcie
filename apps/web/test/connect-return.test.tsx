// D84 on the page: the one Google sign-in at Connect. The page asks the local owner to confirm the account the server holds, shows the
// email as text only, and says each failure in words. Connect starts only on the computer itself.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../src/CloudSection";
import { ConnectReturn, CONNECT_CODES, connectOutcomeText } from "../src/ConnectReturn";
import { ApiError, type CloudStatus } from "../src/api";

const APPROVE = "https://orcie.automapal.com/approve/r1";
const fakeApi = (over: Record<string, unknown> = {}) => ({
  cloudConnectPending: vi.fn(async () => ({ email: "ann@example.test" })),
  cloudConnectConfirm: vi.fn(async () => undefined),
  cloudConnectCancel: vi.fn(async () => undefined),
  ...over,
});

describe("Connect return (D84)", () => {
  it("asks the question with the server's email as plain text, and links only after Confirm", async () => {
    const api = fakeApi({ cloudConnectPending: vi.fn(async () => ({ email: "<b>ann</b>@example.test" })) });
    const onDone = vi.fn();
    render(<ConnectReturn api={api} code="confirm" onDone={onDone} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("connect-email")).toHaveTextContent("<b>ann</b>@example.test");
    expect(document.querySelector("[data-testid=connect-confirm-box] b > b"), "no markup from the email").toBeNull();
    expect(screen.getByTestId("connect-confirm-box")).toHaveTextContent("as the owner of this Orcie?");
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
    expect(screen.queryByTestId("connect-done")).toBeNull();
    fireEvent.click(screen.getByTestId("connect-confirm"));
    expect(await screen.findByTestId("connect-done")).toHaveTextContent("is now this Orcie's owner account");
    expect(api.cloudConnectConfirm).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalled();
  });
  it("Cancel binds nothing and says so", async () => {
    const api = fakeApi();
    render(<ConnectReturn api={api} code="confirm" onDone={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("connect-cancel"));
    expect(await screen.findByTestId("connect-cancelled")).toHaveTextContent("Nothing was connected or linked");
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
    expect(api.cloudConnectCancel).toHaveBeenCalledTimes(1);
  });
  it("a sign-in that no longer waits (another session, or timed out) is said plainly, with no email", async () => {
    render(<ConnectReturn api={fakeApi({ cloudConnectPending: vi.fn(async () => undefined) })} code="confirm" onDone={() => undefined} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("connect-gone")).toHaveTextContent("no longer waiting");
    expect(screen.queryByTestId("connect-email")).toBeNull();
  });
  it("a 409 owner_linked_elsewhere on Confirm links nothing and says why", async () => {
    const api = fakeApi({ cloudConnectConfirm: vi.fn(async () => { throw new ApiError(409, "owner_linked_elsewhere"); }) });
    render(<ConnectReturn api={api} code="confirm" onDone={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("connect-confirm"));
    expect(await screen.findByTestId("connect-outcome")).toHaveTextContent("A different Google account is already this Orcie's owner");
    expect(screen.queryByTestId("connect-done")).toBeNull();
  });
  it.each(CONNECT_CODES.filter((c) => c !== "confirm"))("the code %s is one plain sentence and never asks the server", async (code) => {
    const api = fakeApi();
    render(<ConnectReturn api={api} code={code} onDone={() => undefined} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("connect-outcome")).toHaveTextContent(connectOutcomeText(code));
    expect(connectOutcomeText(code).length).toBeGreaterThan(10);
    expect(api.cloudConnectPending).not.toHaveBeenCalled();
  });
  it("an unknown code says it didn't work, and shows nothing from the address", () => {
    render(<ConnectReturn api={fakeApi()} code={"<script>x</script>"} onDone={() => undefined} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("connect-outcome")).toHaveTextContent("That didn't work. Nothing was connected.");
    expect(document.body.textContent).not.toContain("<script>");
  });
});

describe("Connect on the page (D84)", () => {
  const base: CloudStatus = { offered: true, registered: false, signInReady: false };
  const section = (api: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    render(<CloudSection api={{ cloudStatus: vi.fn(async () => base), cloudRegister: vi.fn(async () => APPROVE), cloudClaimName: vi.fn(), ...api } as never} onSignedOut={() => undefined} pollMs={0} {...extra} />);

  it("Continue with Google starts the one sign-in and leaves for the cloud's page", async () => {
    const navigate = vi.fn();
    const cloudConnect = vi.fn(async () => APPROVE);
    section({ cloudConnect }, { navigate });
    fireEvent.change(await screen.findByTestId("cloud-connect-name"), { target: { value: "ann" } });
    expect(screen.getByTestId("cloud-connect")).toHaveTextContent("Continue with Google");
    fireEvent.click(screen.getByTestId("cloud-connect"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(APPROVE));
    expect(cloudConnect).toHaveBeenCalledWith("ann");
  });
  it("a server without the new route falls back to the older Connect", async () => {
    const cloudRegister = vi.fn(async () => APPROVE);
    section({ cloudConnect: vi.fn(async () => { throw new ApiError(404, "not_found"); }), cloudRegister, cloudStatus: vi.fn(async () => base) });
    fireEvent.change(await screen.findByTestId("cloud-connect-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("cloud-connect"));
    await waitFor(() => expect(cloudRegister).toHaveBeenCalledWith("ann"));
  });
  it("on the public address Connect is not offered at all", async () => {
    section({ publicAddress: true, cloudConnect: vi.fn() });
    expect(await screen.findByTestId("cloud-connect-local-only")).toBeInTheDocument();
    expect(screen.queryByTestId("cloud-connect")).toBeNull();
    expect(screen.queryByTestId("cloud-connect-name")).toBeNull();
  });
  it("connected with no owner Google linked offers the link once; not on the public address", async () => {
    const connected: CloudStatus = { offered: true, registered: true, signInReady: true, instanceId: "inst_1" };
    const { unmount } = section({ cloudStatus: vi.fn(async () => connected) }, { linkOffer: true });
    expect(await screen.findByTestId("cloud-link-offer-link")).toHaveAttribute("href", "/api/auth/google/link");
    unmount();
    section({ cloudStatus: vi.fn(async () => connected), publicAddress: true }, { linkOffer: true });
    await screen.findByTestId("cloud-connected");
    expect(screen.queryByTestId("cloud-link-offer")).toBeNull();
  });
  it("connected and linked shows no offer", async () => {
    section({ cloudStatus: vi.fn(async () => ({ offered: true, registered: true, signInReady: true, instanceId: "inst_1" } as CloudStatus)) });
    await screen.findByTestId("cloud-connected");
    expect(screen.queryByTestId("cloud-link-offer")).toBeNull();
  });
});

describe("Settings reads the return once (D84)", () => {
  it("shows the outcome for ?connect=<code> and takes the code out of the address", async () => {
    const { SettingsPage } = await import("../src/SettingsPage");
    window.history.pushState({}, "", "/settings?connect=token_stale");
    const api = { authMethods: vi.fn(async () => ({ google: true })), people: vi.fn(async () => [{ id: "owner", displayName: "o", email: "", state: "approved", role: "owner", createdAt: "x", googleLinked: false }]) } as never;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    expect(await screen.findByTestId("connect-outcome")).toHaveTextContent("took too long");
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/settings");
  });
});
