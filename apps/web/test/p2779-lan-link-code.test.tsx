// #2779 LAN link flow [automapal-orcie-fe-2]: on the home-network listener the page links by the server's device-code flow
// (/api/cloud/lan-link): the name and Link here, the short code typed at the cloud's /link page, then Finish here (with a
// fresh two-step code when the server asks for one). The 127.0.0.1 path keeps the approve link.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudSection, lanLinkRefusal } from "../src/CloudSection";
import { Api, ApiError, lanUserCode, type CloudStatus, type LanLink } from "../src/api";
import { setLocale } from "../src/i18n";

afterEach(() => { act(() => setLocale("en")); });
const LINK = "https://orcie.automapal.com/link";
const CODE = "WDJB-MJHT";
const notLinked: CloudStatus = { offered: true, registered: false, signInReady: false };
const linked: CloudStatus = { offered: true, registered: true, signInReady: true, instanceId: "inst_1" };

function fake(links: LanLink[], over: Record<string, unknown> = {}) {
  let i = 0;
  let registered = false;
  return {
    cloudStatus: vi.fn(async () => (registered ? linked : notLinked)),
    cloudRegister: vi.fn(async () => "https://orcie.automapal.com/approve/r1"),
    cloudClaimName: vi.fn(),
    lanLinkStart: vi.fn(async (_name: string) => ({ userCode: CODE, linkUrl: LINK })),
    lanLinkStatus: vi.fn(async () => { const l = links[Math.min(i++, links.length - 1)]!; if (l.state === "done") registered = true; return l; }),
    lanLinkConfirm: vi.fn(async (_code?: string) => { registered = true; }),
    lanLinkCancel: vi.fn(async () => undefined),
    ...over,
  };
}
const confirm = (o: Partial<Extract<LanLink, { state: "confirm" }>> = {}): LanLink => ({ state: "confirm", email: "ann@example.com", name: "ann-mac", codeNeeded: false, twoStep: false, ...o });

describe("the LAN link: name, code at the cloud, finish here (#2779)", () => {
  it("Link sends the name, then shows the code and the cloud's /link address, and follows the server to confirm", async () => {
    const a = fake([{ state: "none" }, { state: "waiting", userCode: CODE, linkUrl: LINK }, confirm()]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={5} lan />);
    const name = await screen.findByTestId("cloud-lan-name");
    fireEvent.change(name, { target: { value: "ann-mac" } });
    const go = screen.getByTestId("cloud-connect");
    await waitFor(() => expect(go).toBeEnabled());
    fireEvent.click(go);
    await waitFor(() => expect(a.lanLinkStart).toHaveBeenCalledWith("ann-mac"));
    expect(await screen.findByTestId("cloud-user-code")).toHaveTextContent(CODE);
    expect(screen.getByTestId("cloud-link-url")).toHaveAttribute("href", LINK);
    expect(screen.getByTestId("cloud-link-url")).toHaveTextContent(LINK);
    expect(a.cloudRegister).not.toHaveBeenCalled();
    expect(await screen.findByTestId("cloud-lan-confirm")).toHaveTextContent("The Automapal cloud approved ann-mac for ann@example.com.");
    fireEvent.click(screen.getByTestId("cloud-lan-confirm-yes"));
    await waitFor(() => expect(a.lanLinkConfirm).toHaveBeenCalledWith(undefined));
    await waitFor(() => expect(screen.queryByTestId("cloud-lan-confirm")).toBeNull());
    expect(screen.queryByTestId("cloud-connect")).toBeNull();
  });
  it("over plain http with two-step on: Finish waits for six digits and sends them", async () => {
    const a = fake([confirm({ codeNeeded: true, twoStep: true })]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    const yes = await screen.findByTestId("cloud-lan-confirm-yes");
    expect(yes).toBeDisabled();
    fireEvent.change(screen.getByTestId("cloud-lan-code"), { target: { value: "123456" } });
    expect(yes).toBeEnabled();
    fireEvent.click(yes);
    await waitFor(() => expect(a.lanLinkConfirm).toHaveBeenCalledWith("123456"));
  });
  it("a wrong code says so and the confirm stays", async () => {
    const a = fake([confirm({ codeNeeded: true, twoStep: true })], { lanLinkConfirm: vi.fn(async () => { throw new ApiError(400, "bad_code"); }) });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.change(await screen.findByTestId("cloud-lan-code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByTestId("cloud-lan-confirm-yes"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-lan-confirm")).toBeInTheDocument();
    expect(a.lanLinkStatus).toHaveBeenCalledTimes(1);
  });
  it("code needed but no two-step on the account: says so, Cancel only", async () => {
    render(<CloudSection api={fake([confirm({ codeNeeded: true, twoStep: false })])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-lan-needs-two-step")).toHaveTextContent("needs two-step sign-in");
    expect(screen.queryByTestId("cloud-lan-confirm-yes")).toBeNull();
    expect(screen.getByTestId("cloud-lan-cancel")).toBeEnabled();
  });
  it("Cancel stops the flow and goes back to the name", async () => {
    const a = fake([{ state: "waiting", userCode: CODE, linkUrl: LINK }]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-lan-cancel"));
    await waitFor(() => expect(a.lanLinkCancel).toHaveBeenCalled());
    expect(await screen.findByTestId("cloud-lan-name")).toBeInTheDocument();
  });
  it("after a reload, the flow picks up from GET /api/cloud/lan-link", async () => {
    render(<CloudSection api={fake([{ state: "waiting", userCode: CODE, linkUrl: LINK }])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-user-code")).toHaveTextContent(CODE);
  });
  it("a failed flow says why in our words, and Link works again", async () => {
    render(<CloudSection api={fake([{ state: "failed", code: "request_expired" }])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-connect-error")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-lan-name")).toBeInTheDocument();
  });
  it("not the first owner: the start refusal says so", async () => {
    const a = fake([{ state: "none" }], { lanLinkStart: vi.fn(async () => { throw new ApiError(403, "first_owner_only"); }) });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.change(await screen.findByTestId("cloud-lan-name"), { target: { value: "ann-mac" } });
    await waitFor(() => expect(screen.getByTestId("cloud-connect")).toBeEnabled());
    fireEvent.click(screen.getByTestId("cloud-connect"));
    expect(await screen.findByRole("alert")).toHaveTextContent(lanLinkRefusal(new ApiError(403, "first_owner_only")));
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<CloudSection api={fake([{ state: "waiting", userCode: CODE, linkUrl: LINK }])} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-lan-waiting")).toHaveTextContent("输入这个代码");
  });
  it("127.0.0.1: the approve link, no lan-link calls", async () => {
    const a = fake([{ state: "none" }]);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-approve")).toHaveAttribute("href", "https://orcie.automapal.com/approve/r1");
    expect(a.lanLinkStatus).not.toHaveBeenCalled();
    expect(a.lanLinkStart).not.toHaveBeenCalled();
    expect(screen.queryByTestId("cloud-user-code")).toBeNull();
  });
});

describe("refusals in our words", () => {
  it("maps each lan-link code", () => {
    expect(lanLinkRefusal(new ApiError(403, "needs_two_step"))).toMatch(/two-step/);
    expect(lanLinkRefusal(new ApiError(403, "code_required"))).toMatch(/six-digit/);
    expect(lanLinkRefusal(new ApiError(409, "cloud_not_updated"))).toMatch(/doesn't support linking by code/);
    expect(lanLinkRefusal(new ApiError(409, "request_expired"))).toMatch(/expired/);
    expect(lanLinkRefusal(new ApiError(500, "<b>boom</b>"))).not.toMatch(/boom/);
  });
});

describe("the server's answers are checked before they're shown", () => {
  it("lanUserCode keeps only the cloud's alphabet", () => {
    for (const ok of ["WDJB-MJHT", "BCDF-XZQR"]) expect(lanUserCode(ok)).toBe(ok);
    for (const bad of ["", "ABCD-1234", "wdjb-mjht", "<b>X</b>", "WDJBMJHT", "WDJB MJHT", "AEIO-UBCD", 1234, undefined]) expect(lanUserCode(bad)).toBeUndefined();
  });
  const api = (body: unknown) => {
    const a = new Api({ fetch: (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch });
    (a as unknown as { csrf: string }).csrf = "c";
    return a;
  };
  it("start: a bad code or a link off the cloud's host is refused", async () => {
    expect(await api({ userCode: CODE, linkUrl: LINK, keyPrefix: "abcdEFGH", expiresIn: 600 }).lanLinkStart("ann-mac")).toEqual({ userCode: CODE, linkUrl: LINK, keyPrefix: "abcdEFGH" });
    await expect(api({ userCode: "<x>", linkUrl: LINK }).lanLinkStart("a")).rejects.toMatchObject({ code: "cloud_unreachable" });
    await expect(api({ userCode: CODE, linkUrl: "https://evil.example/link" }).lanLinkStart("a")).rejects.toMatchObject({ code: "cloud_unreachable" });
  });
  it("status: each state, and anything off reads as none", async () => {
    expect(await api({ state: "waiting", userCode: CODE, linkUrl: LINK }).lanLinkStatus()).toEqual({ state: "waiting", userCode: CODE, linkUrl: LINK });
    expect(await api({ state: "waiting", userCode: CODE, linkUrl: "javascript:alert(1)" }).lanLinkStatus()).toEqual({ state: "none" });
    expect(await api({ state: "confirm", email: "a@b.c\u0007", name: "ann-mac", codeNeeded: true, twoStep: "yes" }).lanLinkStatus()).toEqual({ state: "confirm", email: "a@b.c", name: "ann-mac", codeNeeded: true, twoStep: false });
    expect(await api({ state: "failed", code: "Bad Code!" }).lanLinkStatus()).toEqual({ state: "failed", code: "other" });
    expect(await api({ state: "done" }).lanLinkStatus()).toEqual({ state: "done" });
    expect(await api({ state: "weird" }).lanLinkStatus()).toEqual({ state: "none" });
  });
});
