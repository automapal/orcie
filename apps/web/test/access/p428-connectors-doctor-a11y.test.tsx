// #428 a11y pass [automapal-orcie-fe-4]: ConnectorsSection and Doctor. Each error describes the controls it is about (a field it
// names is also aria-invalid); Connect is described by why it is off; Connect, Refresh, Save and a restart are said in a status
// that is in the page before its text appears; a fix button is described by its check; the Home banner says a failed Check
// again. In en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, type Api as ApiT, type DoctorCheck } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { DoctorHomeBanner, DoctorSection } from "../../src/Doctor";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const deferred = () => { let done!: () => void; const p = new Promise<undefined>((r) => { done = () => r(undefined); }); return { p, done }; };
const focusOn = (el: HTMLElement) => { act(() => el.focus()); return el; };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = (name: string) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" } });
const tool = (name: string) => ({ name, description: `${name} does things` });
const conn = (name: string, tools: object[]) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" });
const vault = { entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] };
type Handler = (method: string, url: string) => Response | undefined | Promise<Response | undefined>;
function fakeApi(handler: Handler) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json(vault);
    return (await handler(method, u)) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
const listed = () => json({ servers: [server("linear")], connectors: [conn("linear", [tool("a"), tool("b")])] });
async function mountConnectors(handler: Handler) {
  const api = fakeApi((m, u) => (m === "GET" ? listed() : handler(m, u)));
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
  await screen.findAllByTestId("connector");
}

const WARN: DoctorCheck = { id: "agents", name: "Agents", level: "warn", detail: "2 agents stopped", fix: "Restart them.", action: "restart-agents", agentIds: ["a1"] };
const noop = () => {};

describe.each(["en", "zh-CN"] as const)("#428 connectors and doctor a11y (%s)", (locale) => {
  it("connectors: Refresh is said while it runs and what it found after", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    await mountConnectors(async (m) => { if (m === "POST") { await wait.p; return json({ ...conn("linear", [tool("a"), tool("b")]), dropped: [] }); } return undefined; });
    const said = screen.getByTestId("connectors-status");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    fireEvent.click(focusOn(screen.getByTestId("connector-refresh")));
    expect(said).toHaveTextContent(t("connectors.connectingSaid", { server: "linear" }));
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(said).toHaveTextContent(t("connectors.connectedSaid", { server: "linear", n: 2 })));
  });

  it("connectors: a failed Refresh describes the row's buttons, and its status clears", async () => {
    act(() => setLocale(locale));
    await mountConnectors((m) => (m === "POST" ? json({ error: "x", code: "connector_failed" }, 502) : undefined));
    fireEvent.click(focusOn(screen.getByTestId("connector-refresh")));
    const err = await screen.findByTestId("connector-error");
    const refresh = screen.getByTestId("connector-refresh");
    expect(describedBy(refresh)[0]).toHaveTextContent("linear");
    expect(describedBy(refresh)).toContain(err);
    expect(describedBy(screen.getByTestId("connector-remap"))).toContain(err);
    expect(screen.getByTestId("connectors-status")).toHaveTextContent("");
  });

  it("connectors: an unmapped answer marks the secret to pick, and Connect says why it is off", async () => {
    act(() => setLocale(locale));
    await mountConnectors((m) => (m === "POST" ? json({ error: "x", code: "header_unmapped", headers: ["Authorization"] }, 409) : undefined));
    fireEvent.click(focusOn(screen.getByTestId("connector-refresh")));
    const err = await screen.findByTestId("connector-error");
    const entry = screen.getAllByTestId("connector-entry")[0]!;
    await waitFor(() => expect(entry).toHaveFocus());
    expect(entry).toHaveAttribute("aria-invalid", "true");
    expect(describedBy(entry)).toContain(err);
    const go = screen.getByTestId("connector-connect");
    expect(describedBy(go)).toContain(err);
    expect(describedBy(go)).toContain(screen.getByTestId("connector-unmapped"));
    fireEvent.change(entry, { target: { value: "v_entry00001" } });
    expect(entry).not.toHaveAttribute("aria-invalid");
    expect(describedBy(go)).not.toContain(screen.queryByTestId("connector-unmapped"));
  });

  it("connectors: a failed Save is tied to Save", async () => {
    act(() => setLocale(locale));
    await mountConnectors((m) => (m === "PUT" ? json({ error: "x", code: "boom" }, 500) : undefined));
    fireEvent.click(screen.getAllByTestId("connector-tool-pick")[0]!);
    const save = focusOn(screen.getByTestId("connectors-save"));
    fireEvent.click(save);
    const err = await screen.findByTestId("connectors-error");
    await waitFor(() => expect(screen.getByTestId("connectors-save")).toHaveFocus());
    expect(describedBy(screen.getByTestId("connectors-save"))).toContain(err);
  });

  it("doctor: the fix button names its check; a restart is said while it runs; a failed run is tied to Run again", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    const restartAgent = vi.fn(async () => wait.p);
    const doctor = vi.fn(async () => [WARN]);
    render(<DoctorSection api={{ doctor, restartAgent } as unknown as ApiT} onSignedOut={noop} />);
    const fix = await screen.findByTestId("doctor-action");
    expect(describedBy(fix)[0]?.tagName).toBe("B");
    expect(describedBy(fix)[0]?.closest("li")).toBe(fix.closest("li"));
    const said = screen.getByTestId("doctor-announce");
    fireEvent.click(focusOn(fix));
    expect(said).toHaveTextContent(t("doctor.restarting"));
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(said).not.toHaveTextContent(t("doctor.restarting")));
    doctor.mockRejectedValueOnce(new Error("down"));
    fireEvent.click(screen.getByTestId("doctor-run"));
    const err = await screen.findByTestId("doctor-error");
    expect(describedBy(screen.getByTestId("doctor-run"))).toContain(err);
  });

  it("doctor home: a restart is said, and a failed Check again says so, tied to the button", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    const doctor = vi.fn(async () => [WARN]);
    render(<DoctorHomeBanner api={{ doctor, restartAgent: vi.fn(async () => wait.p) } as unknown as ApiT} onSignedOut={noop} />);
    const fix = await screen.findByTestId("doctor-action");
    expect(describedBy(fix)[0]?.tagName).toBe("B");
    fireEvent.click(fix);
    expect(screen.getByTestId("doctor-home-cleared")).toHaveTextContent(t("doctor.restarting"));
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(screen.getByTestId("doctor-home-cleared")).toHaveTextContent(""));
    doctor.mockRejectedValueOnce(new Error("down"));
    fireEvent.click(screen.getByTestId("doctor-home-run"));
    const err = await screen.findByTestId("doctor-home-error");
    expect(err).toHaveTextContent(t("doctor.failed"));
    expect(describedBy(screen.getByTestId("doctor-home-run"))).toContain(err);
  });
});
