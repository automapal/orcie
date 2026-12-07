// D84 on the page: the one Google sign-in at Connect. The page asks the local owner to confirm the account the server holds, shows the
// email as text only, and says each failure in words. Connect starts only on the computer itself.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../src/CloudSection";
import { ConnectFlow, CONNECT_CODES, connectOutcomeText } from "../src/ConnectReturn";
import { Api, ApiError, type CloudStatus } from "../src/api";

const APPROVE = "https://orcie.automapal.com/approve/r1";
const fakeApi = (over: Record<string, unknown> = {}) => ({
  cloudConnectPending: vi.fn(async () => ({ state: "confirm", email: "ann@example.test" })),
  cloudConnectConfirm: vi.fn(async () => undefined),
  cloudConnectCancel: vi.fn(async () => undefined),
  ...over,
});

const noop = () => undefined;
const flow = (api: ReturnType<typeof fakeApi>, over: Record<string, unknown> = {}) =>
  render(<ConnectFlow api={api as never} start={1} pollMs={0} onDone={noop} onSignedOut={noop} {...over} />);

describe("Connect flow (D84, polling)", () => {
  it("Cancel while still waiting binds nothing", async () => {
    const api = fakeApi({ cloudConnectPending: vi.fn(async () => ({ state: "waiting" })) });
    flow(api, { pollMs: 60_000 });
    fireEvent.click(await screen.findByTestId("connect-cancel"));
    expect(await screen.findByTestId("connect-cancelled")).toBeInTheDocument();
    expect(api.cloudConnectCancel).toHaveBeenCalledTimes(1);
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
  });
  it("waits, then asks with the server's email as plain text, and links only after Link it", async () => {
    const states = [{ state: "waiting" }, { state: "confirm", email: "<b>ann</b>@example.test" }];
    const api = fakeApi({ cloudConnectPending: vi.fn(async () => states.shift() ?? { state: "confirm", email: "<b>ann</b>@example.test" }) });
    const onDone = vi.fn();
    flow(api, { onDone });
    expect(await screen.findByTestId("connect-waiting")).toBeInTheDocument();
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
    expect(await screen.findByTestId("connect-email")).toHaveTextContent("<b>ann</b>@example.test");
    expect(document.querySelector("[data-testid=connect-confirm-box] b > b")).toBeNull();
    expect(screen.getByTestId("connect-confirm-box")).toHaveTextContent("as the owner of this Orcie?");
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("connect-confirm"));
    expect(await screen.findByTestId("connect-done")).toHaveTextContent("is now this Orcie's owner account");
    expect(api.cloudConnectConfirm).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalled();
  });
  it("Cancel binds nothing and says so", async () => {
    const api = fakeApi();
    flow(api);
    await screen.findByTestId("connect-confirm-box"); // the waiting view's Cancel is replaced once the server says confirm
    fireEvent.click(screen.getByTestId("connect-cancel"));
    expect(await screen.findByTestId("connect-cancelled")).toHaveTextContent("Nothing was connected or linked");
    expect(api.cloudConnectConfirm).not.toHaveBeenCalled();
    expect(api.cloudConnectCancel).toHaveBeenCalledTimes(1);
  });
  it("a sign-in that no longer waits (404) is said plainly, with no email", async () => {
    flow(fakeApi({ cloudConnectPending: vi.fn(async () => undefined) }));
    expect(await screen.findByTestId("connect-gone")).toHaveTextContent("no longer waiting");
    expect(screen.queryByTestId("connect-email")).toBeNull();
  });
  it("a 409 owner_linked_elsewhere on Link it links nothing and says why", async () => {
    flow(fakeApi({ cloudConnectConfirm: vi.fn(async () => { throw new ApiError(409, "owner_linked_elsewhere"); }) }));
    fireEvent.click(await screen.findByTestId("connect-confirm"));
    expect(await screen.findByTestId("connect-outcome")).toHaveTextContent("A different Google account is already this Orcie's owner");
    expect(screen.queryByTestId("connect-done")).toBeNull();
  });
  it.each(CONNECT_CODES)("the failure code %s is one plain sentence", async (code) => {
    flow(fakeApi({ cloudConnectPending: vi.fn(async () => ({ state: "failed", code })) }));
    expect(await screen.findByTestId("connect-outcome")).toHaveTextContent(connectOutcomeText(code));
    expect(connectOutcomeText(code).length).toBeGreaterThan(10);
  });
  it("an unknown failure code says it didn't work and shows nothing from the server's text", async () => {
    flow(fakeApi({ cloudConnectPending: vi.fn(async () => ({ state: "failed", code: "<script>x</script>" })) }));
    expect(await screen.findByTestId("connect-outcome")).toHaveTextContent("That didn't work. Nothing was connected.");
    expect(document.body.textContent).not.toContain("<script>");
  });
  it("on first show it looks once, so a reload mid-flow resumes; with no flow it shows nothing", async () => {
    const api = fakeApi({ cloudConnectPending: vi.fn(async () => undefined) });
    flow(api, { start: 0 });
    await waitFor(() => expect(api.cloudConnectPending).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("connect-return")).toBeNull();
  });
});

describe("Connect on the page (D84)", () => {
  const base: CloudStatus = { offered: true, registered: false, signInReady: false };
  const section = (api: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    render(<CloudSection api={{ cloudStatus: vi.fn(async () => base), cloudRegister: vi.fn(async () => APPROVE), cloudClaimName: vi.fn(), ...api } as never} onSignedOut={() => undefined} pollMs={0} {...extra} />);

  it("Continue with Google starts the one sign-in and leaves for the cloud's page", async () => {
    const navigate = vi.fn();
    const cloudConnect = vi.fn(async () => APPROVE);
    section({ cloudConnect, cloudConnectPending: vi.fn(async () => ({ state: "waiting" })), cloudConnectConfirm: vi.fn(), cloudConnectCancel: vi.fn() }, { navigate });
    fireEvent.change(await screen.findByTestId("cloud-connect-name"), { target: { value: "ann" } });
    expect(screen.getByTestId("cloud-connect")).toHaveTextContent("Continue with Google");
    fireEvent.click(screen.getByTestId("cloud-connect"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(APPROVE));
    expect(await screen.findByTestId("connect-waiting")).toBeInTheDocument();
    expect(cloudConnect).toHaveBeenCalledWith("ann");
  });
  it("a 404 from the polling GET means the flow is gone: polling stops and the older register never starts", async () => {
    const cloudRegister = vi.fn(async () => APPROVE);
    const cloudConnectPending = vi.fn(async () => undefined);
    section({ cloudConnect: vi.fn(async () => APPROVE), cloudRegister, cloudConnectPending, cloudConnectConfirm: vi.fn(), cloudConnectCancel: vi.fn() }, { navigate: vi.fn(), connectPollMs: 0 });
    fireEvent.change(await screen.findByTestId("cloud-connect-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("cloud-connect"));
    expect(await screen.findByTestId("connect-gone")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(cloudRegister).not.toHaveBeenCalled();
    expect(cloudConnectPending.mock.calls.length).toBeLessThanOrEqual(2); // one look at mount, one poll; none after "gone"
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

describe("Api.cloudConnectPending (D84)", () => {
  const apiWith = (status: number, body: unknown) => {
    const f = async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    return new Api({ fetch: f as unknown as typeof fetch });
  };
  it("a 404 means no flow: undefined", async () => {
    expect(await apiWith(404, { error: "not found" }).cloudConnectPending()).toBeUndefined();
  });
  it("a 500 throws, so a server error is never shown as 'no longer waiting'", async () => {
    await expect(apiWith(500, { error: "boom" }).cloudConnectPending()).rejects.toBeInstanceOf(ApiError);
  });
  it("a 200 with a state it doesn't know, or an email that is empty or too long, is dropped (undefined)", async () => {
    expect(await apiWith(200, { state: "approved" }).cloudConnectPending()).toBeUndefined();
    expect(await apiWith(200, { state: "confirm", email: "" }).cloudConnectPending()).toBeUndefined();
    expect(await apiWith(200, { state: "confirm", email: "a".repeat(321) }).cloudConnectPending()).toBeUndefined();
  });
  it("reads the three known shapes", async () => {
    expect(await apiWith(200, { state: "waiting" }).cloudConnectPending()).toEqual({ state: "waiting" });
    expect(await apiWith(200, { state: "confirm", email: "ann@example.test" }).cloudConnectPending()).toEqual({ state: "confirm", email: "ann@example.test" });
    expect(await apiWith(200, { state: "failed", code: "token_stale" }).cloudConnectPending()).toEqual({ state: "failed", code: "token_stale" });
  });
});
