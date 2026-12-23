// #2779 LAN link flow [automapal-orcie-fe-2]: from the home-network page the owner picks a name and starts; the server answers with
// a short code and the cloud's address, the page shows both and polls GET /api/cloud/lan-link. When the cloud approved, the owner
// checks the account and confirms (with a two-step code when the server asks), or cancels. The 127.0.0.1 path is unchanged.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import { Api, ApiError, linkCode, type CloudStatus, type LanLink } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });
const LINK = "https://orcie.automapal.com/link";
const notLinked: CloudStatus = { offered: true, registered: false, signInReady: false };
const linked: CloudStatus = { offered: true, registered: true, signInReady: true, instanceId: "inst_1" };
const waiting: LanLink = { state: "waiting", userCode: "WDJB-MJHT", linkUrl: LINK };
const confirm = (codeNeeded: boolean, twoStep: boolean): LanLink => ({ state: "confirm", email: "ann@example.com", name: "ann-home", codeNeeded, twoStep });

function fake(links: LanLink[], opts: { confirm?: () => Promise<void> } = {}) {
  let i = 0;
  let status: CloudStatus = notLinked;
  return {
    cloudStatus: vi.fn(async () => status),
    cloudRegister: vi.fn(async () => "https://orcie.automapal.com/approve/r1"),
    cloudClaimName: vi.fn(),
    lanLinkStart: vi.fn(async (_name: string) => ({ userCode: "WDJB-MJHT", linkUrl: LINK, expiresIn: 600 })),
    lanLink: vi.fn(async () => links[Math.min(i++, links.length - 1)]!),
    lanLinkConfirm: vi.fn(opts.confirm ?? (async () => { status = linked; })),
    lanLinkCancel: vi.fn(async () => undefined),
  };
}

describe("the LAN link: code, address, confirm (#2779)", () => {
  it("start shows the code and the address; the poll reaches confirm; yes links and reloads the status", async () => {
    const a = fake([{ state: "none" }, waiting, confirm(false, false)]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={5} lan />);
    expect(await screen.findByTestId("cloud-lan-name")).toBeInTheDocument();
    const go = screen.getByTestId("cloud-connect");
    await waitFor(() => expect(go).toBeEnabled());
    fireEvent.click(go);
    expect(await screen.findByTestId("cloud-user-code")).toHaveTextContent("WDJB-MJHT");
    expect(a.lanLinkStart).toHaveBeenCalledWith(expect.stringMatching(/./));
    expect(a.cloudRegister).not.toHaveBeenCalled();
    expect(screen.getByTestId("cloud-lan-open")).toHaveAttribute("href", LINK);
    expect(screen.getByTestId("cloud-lan-url")).toHaveTextContent(LINK);
    expect(screen.getByTestId("cloud-lan-waiting")).toHaveTextContent("10 minutes");
    expect(await screen.findByTestId("cloud-lan-account")).toHaveTextContent("Link this Orcie as ann-home to the account ann@example.com?");
    expect(screen.queryByTestId("cloud-lan-code")).toBeNull();
    fireEvent.click(screen.getByTestId("cloud-lan-confirm-yes"));
    await waitFor(() => expect(a.lanLinkConfirm).toHaveBeenCalledWith(undefined));
    await waitFor(() => expect(screen.queryByTestId("cloud-lan-confirm")).toBeNull());
    expect(a.cloudStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
  it("with two-step on, the server's ask for a code shows the box; yes waits for 6 digits and sends them", async () => {
    const a = fake([confirm(true, true)]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    const box = await screen.findByTestId("cloud-lan-code");
    const yes = screen.getByTestId("cloud-lan-confirm-yes");
    expect(yes).toBeDisabled();
    fireEvent.change(box, { target: { value: "12a3456" } });
    expect(yes).toBeEnabled();
    fireEvent.click(yes);
    await waitFor(() => expect(a.lanLinkConfirm).toHaveBeenCalledWith("123456"));
  });
  it("a wrong code keeps the confirm step, clears the box and says so", async () => {
    const a = fake([confirm(true, true)], { confirm: async () => { throw new ApiError(400, "bad_code"); } });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.change(await screen.findByTestId("cloud-lan-code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByTestId("cloud-lan-confirm-yes"));
    expect(await screen.findByTestId("cloud-error")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-lan-code")).toHaveValue("");
    expect(screen.getByTestId("cloud-lan-confirm")).toBeInTheDocument();
  });
  it("a code is needed but two-step isn't set up: tell the owner to set it up first, no confirm button", async () => {
    const a = fake([confirm(true, false)]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-lan-needs-two-step")).toHaveTextContent("two-step sign-in isn't set up yet");
    expect(screen.queryByTestId("cloud-lan-confirm-yes")).toBeNull();
    expect(screen.queryByTestId("cloud-lan-code")).toBeNull();
  });
  it("the server's needs_two_step answer to confirm shows the same", async () => {
    const a = fake([confirm(false, false)], { confirm: async () => { throw new ApiError(403, "needs_two_step"); } });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-lan-confirm-yes"));
    expect(await screen.findByTestId("cloud-lan-needs-two-step")).toBeInTheDocument();
  });
  it("an expired request goes back to the start with the expired line", async () => {
    const a = fake([confirm(false, false)], { confirm: async () => { throw new ApiError(409, "request_expired"); } });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-lan-confirm-yes"));
    expect(await screen.findByTestId("cloud-expired")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-connect")).toBeInTheDocument();
  });
  it("cancel stops the flow and goes back to the start", async () => {
    const a = fake([waiting]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-lan-cancel"));
    await waitFor(() => expect(a.lanLinkCancel).toHaveBeenCalled());
    expect(await screen.findByTestId("cloud-connect")).toBeInTheDocument();
    expect(screen.queryByTestId("cloud-lan-waiting")).toBeNull();
  });
  it("after a reload, the code comes from GET /api/cloud/lan-link", async () => {
    render(<CloudSection api={fake([{ state: "waiting", userCode: "ABCD-1234", linkUrl: LINK }])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-user-code")).toHaveTextContent("ABCD-1234");
  });
  it("a failed flow says why, with the start below", async () => {
    render(<CloudSection api={fake([{ state: "failed", code: "cloud_refused" }])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-connect-error")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-connect")).toBeInTheDocument();
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<CloudSection api={fake([waiting])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-user-code-block")).toHaveTextContent("登录后输入这个代码");
    expect(screen.getByTestId("cloud-lan-open")).toHaveTextContent("打开 Automapal 云");
  });
  it("127.0.0.1: no code, the approve link only, as before", async () => {
    const a = fake([{ state: "none" }]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-approve")).toHaveAttribute("href", "https://orcie.automapal.com/approve/r1");
    expect(a.lanLinkStart).not.toHaveBeenCalled();
    expect(a.lanLink).not.toHaveBeenCalled();
    expect(screen.queryByTestId("cloud-connect-lan")).toBeNull();
    expect(screen.queryByTestId("cloud-user-code")).toBeNull();
  });
});

describe("the server's answers are checked before they're shown", () => {
  it("linkCode keeps device codes and drops anything else", () => {
    for (const ok of ["WDJB-MJHT", "ABCD1234", "AB-CD-EF"]) expect(linkCode(ok)).toBe(ok);
    for (const bad of ["", "abc-def", "<b>X</b>", "A", "WDJB MJHT", 1234, undefined, "A".repeat(30)]) expect(linkCode(bad)).toBeUndefined();
  });
  const api = (body: unknown) => {
    const a = new Api({ fetch: (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch });
    (a as unknown as { csrf: string }).csrf = "c";
    return a;
  };
  it("lanLinkStart passes a good answer and refuses a bad code", async () => {
    expect(await api({ userCode: "WDJB-MJHT", linkUrl: LINK, expiresIn: 600, keyPrefix: "abcdEFGH" }).lanLinkStart("ann-home"))
      .toEqual({ userCode: "WDJB-MJHT", linkUrl: LINK, expiresIn: 600, keyPrefix: "abcdEFGH" });
    await expect(api({ userCode: "<script>", linkUrl: LINK, expiresIn: 600 }).lanLinkStart("ann-home")).rejects.toBeInstanceOf(ApiError);
  });
  it("lanLink keeps the states it knows and makes anything else none", async () => {
    expect(await api({ state: "waiting", userCode: "WDJB-MJHT", linkUrl: LINK }).lanLink()).toEqual(waiting);
    expect(await api({ state: "waiting", userCode: "bad code", linkUrl: LINK }).lanLink()).toEqual({ state: "none" });
    expect(await api({ state: "confirm", email: "ann@example.com", name: "ann-home", codeNeeded: true, twoStep: "yes" }).lanLink()).toEqual(confirm(true, false));
    expect(await api({ state: "failed", code: "<b>" }).lanLink()).toEqual({ state: "failed", code: "cloud_refused" });
    expect(await api({ state: "done" }).lanLink()).toEqual({ state: "done" });
    expect(await api({ state: "odd" }).lanLink()).toEqual({ state: "none" });
    const old = new Api({ fetch: (async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } })) as unknown as typeof fetch });
    expect(await old.lanLink()).toEqual({ state: "none" });
  });
});
