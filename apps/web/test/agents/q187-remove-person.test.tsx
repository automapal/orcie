// Q187 (owner #3659/#3661) [automapal-orcie-fe-2]: "Remove" on the People page, beside Turn off. It asks first, naming the
// person; Confirm calls DELETE /api/people/:id once, the row goes, focus goes to the heading and the live region says so.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { auditWords, detailParts } from "../../src/AuditPage";
import type { PersonView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { PeoplePage } from "../../src/PeoplePage";

afterEach(() => { act(() => setLocale("en")); });

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: `${id} name`, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
const ALL = [person("owner", { role: "owner", email: "" }), person("co", { role: "owner" }), person("m1"), person("pend", { state: "pending" }), person("off", { state: "disabled" })];

function page(firstOwner = true, removePerson = vi.fn(async (_id: string) => undefined)) {
  let list = ALL;
  const api = { firstOwner, people: vi.fn(async () => list), sessions: vi.fn(async () => []),
    removePerson: vi.fn(async (id: string) => { await removePerson(id); list = list.filter((p) => p.id !== id); }) } as unknown as Api & { removePerson: ReturnType<typeof vi.fn> };
  render(<PeoplePage api={api} onSignedOut={() => undefined} />);
  return { api, removePerson };
}
const row = async (id: string) => (await screen.findAllByTestId("person-row")).find((r) => r.getAttribute("data-id") === id);

describe("People page: Remove", () => {
  it("asks first naming the person, then calls DELETE once; the row goes, focus goes to the heading and it is said", async () => {
    const { removePerson } = page();
    const r = (await row("m1"))!;
    fireEvent.click(within(r).getByTestId("person-remove"));
    expect(removePerson).not.toHaveBeenCalled();
    expect(r).toHaveTextContent("Remove m1 name for good?");
    expect(within(r).getByTestId("person-remove-confirm")).toHaveTextContent("Remove m1 name");
    fireEvent.click(within(r).getByTestId("person-remove-confirm"));
    fireEvent.click(within(r).getByTestId("person-remove-confirm")); // a second press in the same tick is turned back
    await waitFor(() => expect(removePerson).toHaveBeenCalledWith("m1"));
    expect(removePerson).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("people-status")).toHaveTextContent("Removed m1 name."));
    expect(await row("m1")).toBeUndefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("people-title")));
  });
  it("Cancel calls nothing and focus goes back to Remove", async () => {
    const { removePerson } = page();
    const r = (await row("m1"))!;
    fireEvent.click(within(r).getByTestId("person-remove"));
    fireEvent.click(within(r).getByTestId("person-remove-cancel"));
    expect(within(r).queryByTestId("person-remove-confirm")).toBeNull();
    expect(removePerson).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(within(r).getByTestId("person-remove")));
  });
  it("is beside Turn off for members in any state and, for the first owner, on a co-owner; never on the first owner", async () => {
    page(true);
    for (const id of ["co", "m1", "pend", "off"]) expect(within((await row(id))!).getByTestId("person-remove"), id).toBeInTheDocument();
    expect(within((await row("owner"))!).queryByTestId("person-remove")).toBeNull();
    const buttons = within((await row("m1"))!).getAllByRole("button").map((b) => b.getAttribute("data-testid"));
    expect(buttons.indexOf("person-remove")).toBe(buttons.indexOf("person-disable") + 1);
  });
  it("a co-owner viewing the page gets no Remove on another co-owner", async () => {
    page(false);
    expect(within((await row("co"))!).queryByTestId("person-remove")).toBeNull();
    expect(within((await row("m1"))!).getByTestId("person-remove")).toBeInTheDocument();
  });
  it("a refusal is shown and the row stays", async () => {
    page(true, vi.fn(async () => { throw new ApiError(403, "first_owner_only"); }));
    const r = (await row("m1"))!;
    fireEvent.click(within(r).getByTestId("person-remove"));
    fireEvent.click(within(r).getByTestId("person-remove-confirm"));
    await waitFor(() => expect(screen.getByTestId("people-error")).toHaveTextContent(/./));
    expect(await row("m1")).toBeDefined();
  });
  it("Api.removePerson sends DELETE /api/people/:id and takes a 204", async () => {
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/session") return new Response(JSON.stringify({ role: "owner", csrfToken: "c" }), { status: 200, headers: { "Content-Type": "application/json" } });
      void init; return new Response(null, { status: 204 });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.removePerson("p_abc");
    const call = f.mock.calls.find(([u]) => String(u) === "/api/people/p_abc");
    expect(call?.[1]?.method).toBe("DELETE");
  });
  it("has its own words in en and zh-CN", () => {
    const keys = ["people.remove", "people.remove.ask", "people.remove.confirm", "people.done.remove", "audit.kind.person.removed"] as const;
    for (const k of keys) {
      const en = t(k, { name: "A" }, "en"), zh = t(k, { name: "A" }, "zh-CN");
      expect(en).not.toBe(k); expect(zh).not.toBe(k); expect(zh).not.toBe(en);
    }
  });
});

describe("audit: person.removed", () => {
  it("reads in words and names both people", () => {
    expect(auditWords("person.removed")).toBe("Person removed");
    const names = { agent: () => undefined, room: () => undefined, vault: () => undefined, request: () => undefined, person: (id: string) => ({ p_mia: "Mia", owner: "Ann" } as Record<string, string>)[id] };
    expect(detailParts("person.removed", "p_mia (member) by owner", names).map((p) => p.text).join("")).toBe("Mia (member) by Ann");
  });
});
