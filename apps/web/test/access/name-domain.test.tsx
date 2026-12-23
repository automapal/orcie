// D92: a self-hosted cloud's name domain comes from the server, never the fixed default (Author: automapal-backend-dev-2).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import { routeLine } from "../../src/Pairing";
import { Api, type CloudStatus } from "../../src/api";
import { NAME_DOMAIN } from "../../src/contract";

afterEach(cleanup);
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const DOM = "user.example.org";

describe("a name domain other than the default", () => {
  it("keeps the cloud address the server sends when it is under the server's domain", async () => {
    const api = new Api({ fetch: (async () => json({ offered: true, registered: true, signInReady: true, nameDomain: DOM, name: "ann", address: `https://ann.${DOM}`, nameState: "active" })) as unknown as typeof fetch });
    const s = await api.cloudStatus();
    expect(s.nameDomain).toBe(DOM);
    expect(s.address).toBe(`https://ann.${DOM}`);
  });
  it("still drops an address outside that domain, and ignores a malformed domain", async () => {
    const other = new Api({ fetch: (async () => json({ offered: true, registered: true, signInReady: true, nameDomain: DOM, name: "ann", address: `https://ann.${NAME_DOMAIN}` })) as unknown as typeof fetch });
    expect((await other.cloudStatus()).address).toBeUndefined();
    const bad = new Api({ fetch: (async () => json({ offered: true, registered: true, signInReady: true, nameDomain: "Evil.Example/x", name: "ann", address: `https://ann.${NAME_DOMAIN}` })) as unknown as typeof fetch });
    const s = await bad.cloudStatus();
    expect(s.nameDomain).toBeUndefined(); expect(s.address).toBe(`https://ann.${NAME_DOMAIN}`);
  });
  it("Settings shows the hint and the address under the server's domain", async () => {
    const st: CloudStatus = { offered: true, registered: true, signInReady: true, nameDomain: DOM, name: "ann", nameState: "active" } as CloudStatus;
    const api = { cloudStatus: vi.fn(async () => st), cloudRegister: vi.fn(), cloudClaimName: vi.fn() };
    render(<CloudSection api={api as never} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("cloud-address")).toHaveTextContent(`ann.${DOM}`.replace(/\./g, ".")));
    expect(document.body.textContent).not.toContain(NAME_DOMAIN);
  });
  it("the peer route line uses the given domain", () => {
    const p = { via: "tunnel", address: "relay:bob" } as never;
    expect(routeLine(p, DOM)).toBe(`Through the Automapal cloud (bob.${DOM})`);
    expect(routeLine(p)).toBe(`Through the Automapal cloud (bob.${NAME_DOMAIN})`);
  });
});
