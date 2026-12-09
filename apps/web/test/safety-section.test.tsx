// D102 relaxed mode (draft against the proposed GET/PUT /api/settings/safety {relaxed}): off by default, turning it on asks once
// with the risk line, turning it off doesn't ask, and a route that isn't served or can't be read offers no switch.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../src/api";
import { SAFETY_TEXT, SafetySection } from "../src/SafetySection";

const fake = (relaxed: boolean | undefined, set = vi.fn(async (on: boolean) => ({ relaxed: on }))) =>
  ({ api: { safety: vi.fn(async () => (relaxed === undefined ? undefined : { relaxed })), setSafety: set } as unknown as Api, set });

describe("Settings → Safety: relaxed mode (D102)", () => {
  it("is off by default; turning it on asks with the risk line, and Cancel changes nothing", async () => {
    const { api, set } = fake(false);
    render(<SafetySection api={api} onSignedOut={() => undefined} />);
    const sw = await screen.findByTestId("safety-relaxed");
    expect(sw).not.toBeChecked();
    expect(screen.getByTestId("safety-state")).toHaveTextContent("Off");
    fireEvent.click(sw);
    expect(screen.getByTestId("safety-confirm")).toHaveTextContent("Web pages and files your agents read could make them use your passwords or memory. Passwords your agents fetch can be sent to any site.");
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("safety-confirm-no"));
    expect(screen.queryByTestId("safety-confirm")).toBeNull();
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("safety-relaxed"));
    fireEvent.click(screen.getByTestId("safety-confirm-yes"));
    await waitFor(() => expect(set).toHaveBeenCalledWith(true));
    expect(await screen.findByTestId("safety-note")).toHaveTextContent(SAFETY_TEXT.on);
    expect(screen.getByTestId("safety-relaxed")).toBeChecked();
  });
  it("turning it off doesn't ask", async () => {
    const { api, set } = fake(true);
    render(<SafetySection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("safety-relaxed"));
    expect(screen.queryByTestId("safety-confirm")).toBeNull();
    await waitFor(() => expect(set).toHaveBeenCalledWith(false));
    expect(await screen.findByTestId("safety-note")).toHaveTextContent(SAFETY_TEXT.off);
  });
  it("a route that isn't served, or can't be read, offers no switch", async () => {
    render(<SafetySection api={fake(undefined).api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("safety-unavailable")).toHaveTextContent(SAFETY_TEXT.unavailable);
    expect(screen.queryByTestId("safety-relaxed")).toBeNull();
  });
  it("a refused change says so and keeps the switch as it was", async () => {
    const { api } = fake(false, vi.fn(async () => { throw new ApiError(403); }));
    render(<SafetySection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("safety-relaxed"));
    fireEvent.click(screen.getByTestId("safety-confirm-yes"));
    expect(await screen.findByTestId("safety-note")).toHaveTextContent("You are not allowed to do that.");
    expect(screen.getByTestId("safety-relaxed")).not.toBeChecked();
  });
  it("the client reads only a literal true, treats 404/501 as not served, and PUTs {relaxed}", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    let get: Response = new Response(JSON.stringify({ relaxed: "yes" }), { status: 200, headers: { "Content-Type": "application/json" } });
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      calls.push([String(u), i]);
      if (String(u) === "/api/session") return new Response(JSON.stringify({ csrfToken: "t" }), { status: 200, headers: { "Content-Type": "application/json" } });
      return i?.method === "PUT" ? new Response(JSON.stringify({ relaxed: true }), { status: 200, headers: { "Content-Type": "application/json" } }) : get;
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.safety()).toEqual({ relaxed: false });
    get = new Response(JSON.stringify({ code: "nope" }), { status: 501, headers: { "Content-Type": "application/json" } });
    expect(await api.safety()).toBeUndefined();
    expect(await api.setSafety(true)).toEqual({ relaxed: true });
    expect(calls.at(-1)![0]).toBe("/api/settings/safety");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ relaxed: true });
  });
});
