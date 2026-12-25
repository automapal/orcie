// #311: the agent connectors list a11y pass: Escape on Change secrets, busy buttons keep focus (aria-disabled, one press),
// Retry keeps focus then moves it to the heading, a status loading line and a heading id per section (en + zh-CN).
// [automapal-orcie-fe-2]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = (name: string) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" } });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools: [{ name: "a" }], refreshedAt: "2026-12-22T10:00:00Z" });
const vault = { entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] };

function fakeApi(handler: (method: string, url: string) => Response | Promise<Response> | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json(vault);
    return (await handler(method, u)) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
/** A deferred answer: the test decides when the server replies. */
function later() { let done!: (r: Response) => void; const p = new Promise<Response>((r) => { done = r; }); return { p, done }; }
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const rowOf = (name: string) => screen.getAllByTestId("connector").find((r) => r.getAttribute("data-name") === name)!;
const listing = { servers: [server("linear"), server("gh")], connectors: [conn("linear")] };
afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#311 agent connectors a11y (%s)", (locale) => {
  it("each section is named by its own heading; the loading line is a status", async () => {
    act(() => setLocale(locale));
    const wait = later();
    // Each section reads its own copy: a Response body can be read once.
    const api = fakeApi((m) => (m === "GET" ? wait.p.then((r) => r.clone()) : undefined));
    await api.session();
    render(<><ConnectorsSection api={api} agentId="a1" name="Ada" /><ConnectorsSection api={api} agentId="a2" name="Bo" /></>);
    expect(screen.getAllByTestId("connectors-loading")[0]).toHaveAttribute("role", "status");
    await act(async () => { wait.done(json(listing)); });
    await waitFor(() => expect(screen.getAllByTestId("connectors-list")).toHaveLength(2));
    const sections = screen.getAllByTestId("connectors");
    const ids = sections.map((s) => s.getAttribute("aria-labelledby"));
    expect(new Set(ids).size).toBe(2);
    sections.forEach((s, i) => expect(document.getElementById(ids[i]!)).toBe(within(s).getByTestId("connectors-title")));
  });

  it("Escape in Change secrets closes it and focus goes back to Change secrets; a new row ignores Escape", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((m) => (m === "GET" ? json(listing) : undefined));
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findAllByTestId("connector");
    press(within(rowOf("linear")).getByTestId("connector-remap"));
    const entry = await waitFor(() => { const e = within(rowOf("linear")).getAllByTestId("connector-entry")[0]!; expect(document.activeElement).toBe(e); return e; });
    fireEvent.keyDown(entry, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(within(rowOf("linear")).getByTestId("connector-remap")));
    expect(within(rowOf("linear")).queryByTestId("connector-map")).toBeNull();
    // "gh" is not connected yet: its form is the only way to connect it, so Escape leaves it open.
    fireEvent.keyDown(within(rowOf("gh")).getAllByTestId("connector-entry")[0]!, { key: "Escape" });
    expect(within(rowOf("gh")).getByTestId("connector-map")).toBeInTheDocument();
  });

  // [automapal-orcie-be-2] The connector map uses the shared onEscape: an Escape an inner control already handled
  // (defaultPrevented) leaves Change secrets open; a plain Escape still closes it.
  it("an Escape already handled inside Change secrets does not close it", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((m) => (m === "GET" ? json(listing) : undefined));
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findAllByTestId("connector");
    press(within(rowOf("linear")).getByTestId("connector-remap"));
    const entry = await waitFor(() => { const e = within(rowOf("linear")).getAllByTestId("connector-entry")[0]!; expect(document.activeElement).toBe(e); return e; });
    const handled = (e: Event) => { if ((e as KeyboardEvent).key === "Escape") e.preventDefault(); };
    entry.addEventListener("keydown", handled);
    fireEvent.keyDown(entry, { key: "Escape" });
    expect(within(rowOf("linear")).getByTestId("connector-map")).toBeInTheDocument();
    entry.removeEventListener("keydown", handled);
    fireEvent.keyDown(entry, { key: "Escape" });
    await waitFor(() => expect(within(rowOf("linear")).queryByTestId("connector-map")).toBeNull());
  });

  it("Refresh and Connect stay focused while they run, take one press, and Escape waits for the answer", async () => {
    act(() => setLocale(locale));
    let posts = 0; let wait = later();
    const api = fakeApi((m) => { if (m === "GET") return json(listing); if (m === "POST") { posts++; return wait.p; } return undefined; });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findAllByTestId("connector");
    const refresh = within(rowOf("linear")).getByTestId("connector-refresh");
    press(refresh);
    await waitFor(() => expect(refresh).toHaveAttribute("aria-disabled", "true"));
    expect(document.activeElement).toBe(refresh);
    expect(within(rowOf("linear")).getByTestId("connector-remap")).toHaveAttribute("aria-disabled", "true");
    press(refresh);
    expect(posts).toBe(1);
    await act(async () => { wait.done(json({ ...conn("linear"), dropped: [] })); });
    await waitFor(() => expect(refresh).not.toHaveAttribute("aria-disabled"));
    expect(document.activeElement).toBe(refresh);

    // Connect from Change secrets: Escape and Cancel do nothing until the answer; then focus is on Refresh.
    wait = later();
    press(within(rowOf("linear")).getByTestId("connector-remap"));
    const connect = await within(rowOf("linear")).findByTestId("connector-connect");
    press(connect);
    await waitFor(() => expect(connect).toHaveAttribute("aria-disabled", "true"));
    expect(document.activeElement).toBe(connect);
    fireEvent.keyDown(connect, { key: "Escape" });
    press(within(rowOf("linear")).getByTestId("connector-remap-cancel"));
    expect(within(rowOf("linear")).getByTestId("connector-map")).toBeInTheDocument();
    await act(async () => { wait.done(json({ ...conn("linear"), dropped: [] })); });
    await waitFor(() => expect(document.activeElement).toBe(within(rowOf("linear")).getByTestId("connector-refresh")));
    expect(posts).toBe(2);
  });

  it("Save stays focused while it runs and takes one press; removing every tool is saved the same way", async () => {
    act(() => setLocale(locale));
    let puts = 0; const wait = later();
    const api = fakeApi((m) => {
      if (m === "GET") return json({ ...listing, picked: [{ server: "linear", tools: ["a"] }] });
      if (m === "PUT") { puts++; return wait.p; }
      return undefined;
    });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const pick = await screen.findByTestId("connector-tool-pick");
    expect(pick).toBeChecked();
    fireEvent.click(pick);
    const save = screen.getByTestId("connectors-save");
    press(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(document.activeElement).toBe(save);
    press(save);
    expect(puts).toBe(1);
    await act(async () => { wait.done(json({ connectors: [] })); });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-saved")));
    expect(screen.getByTestId("connector-tool-pick")).not.toBeChecked();
  });

  it("Retry keeps focus while it loads, and focus goes to the heading once the list is in", async () => {
    act(() => setLocale(locale));
    let gets = 0; const wait = later();
    const api = fakeApi((m) => { if (m !== "GET") return undefined; gets++; return gets === 1 ? json({ error: "x" }, 500) : wait.p; });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const retry = await screen.findByTestId("connectors-retry");
    press(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    expect(document.activeElement).toBe(retry);
    press(retry);
    expect(gets).toBe(2);
    await act(async () => { wait.done(json(listing)); });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("connectors-title")));
    expect(screen.queryByTestId("connectors-load-error")).toBeNull();
  });
});
