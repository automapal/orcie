// D109 on the owner's side: an email invite's join link, shown once, and a member's one-time password reset link.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { PeoplePage } from "../../src/PeoplePage";
import { Api, ApiError } from "../../src/api";
import type { PersonView } from "../../src/contract";

const T = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-1000), expiresAt: when(13 * 86_400_000) });

async function invite(createInvite: ReturnType<typeof vi.fn>) {
  render(<Invites api={{ invites: vi.fn(async () => []), createInvite } as unknown as Api} rooms={[]} onSignedOut={() => undefined} />);
  fireEvent.click(await screen.findByTestId("invite-new"));
  fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "ann@example.test" } });
  fireEvent.click(screen.getByTestId("invite-create"));
}

describe("D109: an email invite's join link", () => {
  it("shows the link once, read-only, and Done forgets it", async () => {
    await invite(vi.fn(async () => ({ ...inv("dd44dd44dd44dd44"), joinUrl: `https://x.example/join/${T}` })));
    const url = (await screen.findByTestId("invite-join-url")) as HTMLInputElement;
    expect(url.value).toBe(`https://x.example/join/${T}`);
    expect(url.readOnly).toBe(true);
    expect(screen.getByTestId("invite-made")).toHaveTextContent("ann@example.test");
    fireEvent.click(screen.getByTestId("invite-join-done"));
    expect(screen.queryByTestId("invite-made")).toBeNull();
  });
  it("no join link in the answer: nothing extra shows", async () => {
    await invite(vi.fn(async () => inv("dd44dd44dd44dd44")));
    await waitFor(() => expect(screen.queryByTestId("invite-form")).toBeNull());
    expect(screen.queryByTestId("invite-made")).toBeNull();
  });
  it("api drops a joinUrl that isn't an exact /join/<token> link", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ...inv("dd44dd44dd44dd44"), joinUrl: `javascript:alert(1)//join/${T}` }), { status: 201 }));
    const api = new Api({ fetch: f });
    (api as unknown as { csrf: string }).csrf = "c";
    const r = await api.createInvite({ email: "a@b.co", role: "member", canSend: true, rooms: [] } as never);
    expect("joinUrl" in r).toBe(false);
  });
});

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
function people(createPasswordReset: ReturnType<typeof vi.fn>, list: PersonView[]) {
  const api = { people: vi.fn(async () => list), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), createPasswordReset } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
}

describe("D109: a member's reset link", () => {
  it("the owner's row has none; a member's makes a link shown once on that row", async () => {
    const createPasswordReset = vi.fn(async () => `https://x.example/reset/${T}`);
    people(createPasswordReset, [person("owner1", { role: "owner" }), person("ann00000", { googleLinked: false })]);
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[0]!).queryByTestId("person-reset")).toBeNull();
    fireEvent.click(within(rows[1]!).getByTestId("person-reset"));
    expect(((await within(rows[1]!).findByTestId("person-reset-url")) as HTMLInputElement).value).toBe(`https://x.example/reset/${T}`);
    expect(createPasswordReset).toHaveBeenCalledWith("ann00000");
    fireEvent.click(within(rows[1]!).getByTestId("person-reset-done"));
    expect(screen.queryByTestId("person-reset-made")).toBeNull();
  });
  it("a Google-only member: 409 no_password says so", async () => {
    people(vi.fn(async () => { throw new ApiError(409, "no_password"); }), [person("bob00000", { googleLinked: false })]);
    fireEvent.click(await screen.findByTestId("person-reset"));
    expect(await screen.findByTestId("people-error")).toHaveTextContent("signs in with Google");
    expect(screen.queryByTestId("person-reset-made")).toBeNull();
  });
  it("a Google member's row has no reset button", async () => {
    people(vi.fn(), [person("dan00000")]);
    await screen.findAllByTestId("person-row");
    expect(screen.queryByTestId("person-reset")).toBeNull();
  });
  it("a waiting person has no reset button", async () => {
    people(vi.fn(), [person("cat00000", { state: "pending", googleLinked: false })]);
    await screen.findAllByTestId("person-row");
    expect(screen.queryByTestId("person-reset")).toBeNull();
  });
});
