// D107: the pure Tailscale pieces (design docs/design/d107-tailscale.md). Author: automapal-backend-dev.
import { describe, expect, it } from "vitest";
import { clientFromForwarded, createSigninCap, createStatusGate, funnelReaches, pointsHere, proxyPort } from "../../src/domain/tailscale.js";

const NAME = "box.tail1234.ts.net", PORT = 41641;
/** A serve config as `tailscale serve status --json` writes it. */
const serve = (web: Record<string, string>, funnel: Record<string, boolean> = {}) => ({
  TCP: Object.fromEntries(Object.keys(web).map((hp) => [hp.split(":")[1], { HTTPS: true }])),
  Web: Object.fromEntries(Object.entries(web).map(([hp, proxy]) => [hp, { Handlers: { "/": { Proxy: proxy } } }])),
  ...(Object.keys(funnel).length ? { AllowFunnel: funnel } : {}),
});

describe("D107 proxy targets", () => {
  it("reads our port however Tailscale writes it (QA on 2fba7f1b)", () => {
    for (const t of [`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, `127.0.0.1:${PORT}`, `localhost:${PORT}`, `${PORT}`, `HTTP://LOCALHOST:${PORT}/`, `https+insecure://127.0.0.1:${PORT}`, `http://[::1]:${PORT}`])
      expect([t, proxyPort(t)]).toEqual([t, PORT]);
    for (const t of ["http://10.0.0.5:41641", "http://example.com:41641", "", "not a target", undefined, 41641])
      expect([t, proxyPort(t)]).toEqual([t, undefined]);
  });
});

describe("D107 funnel", () => {
  it("reaches us on any port whose handler proxies to our port, 443, 8443 or 10000; not one that proxies elsewhere (QA on ffb1c190)", () => {
    expect(funnelReaches(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }), PORT)).toBe(false); // serve only
    expect(funnelReaches(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }, { [`${NAME}:443`]: true }), PORT)).toBe(true);
    expect(funnelReaches(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}`, [`${NAME}:8443`]: `localhost:${PORT}` }, { [`${NAME}:8443`]: true }), PORT)).toBe(true);
    expect(funnelReaches(serve({ [`${NAME}:10000`]: `${PORT}` }, { [`${NAME}:10000`]: true }), PORT)).toBe(true);
    expect(funnelReaches(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}`, [`${NAME}:8443`]: "http://127.0.0.1:3000" }, { [`${NAME}:8443`]: true }), PORT)).toBe(false);
    expect(funnelReaches(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }, { [`${NAME}:443`]: false }), PORT)).toBe(false);
    expect(funnelReaches({}, PORT)).toBe(false);
  });
  it("pointsHere is name:443 to our port", () => {
    expect(pointsHere(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }), NAME, PORT)).toBe(true);
    expect(pointsHere(serve({ [`${NAME}:443`]: "http://127.0.0.1:3000" }), NAME, PORT)).toBe(false);
    expect(pointsHere(serve({ [`other.tail1234.ts.net:443`]: `http://127.0.0.1:${PORT}` }), NAME, PORT)).toBe(false);
  });
});

describe("D107 status gate", () => {
  it("funnel blocks at once; two failed reads in a row block, one doesn't; one good read clears it (QA on ffb1c190)", () => {
    const g = createStatusGate({ port: PORT, name: NAME });
    expect(g.blocked()).toBeUndefined();
    g.note(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }, { [`${NAME}:443`]: true }));
    expect(g.blocked()).toBe("tailscale_funnel_on");
    g.note(serve({ [`${NAME}:443`]: `http://127.0.0.1:${PORT}` }));
    expect(g.blocked()).toBeUndefined();
    expect(g.view()).toEqual({ funnel: false, statusUnknown: false, pointsHere: true });
    g.note(undefined);
    expect(g.blocked()).toBeUndefined(); // one failed read alone changes nothing
    g.note("not json" as unknown);
    expect(g.blocked()).toBe("tailscale_status_unknown");
    g.note(serve({}));
    expect(g.blocked()).toBeUndefined();
    expect(g.view().pointsHere).toBe(false);
  });
});

describe("D107 client address and sign-in cap", () => {
  it("takes the last X-Forwarded-For entry, the one tailscaled wrote", () => {
    expect(clientFromForwarded("203.0.113.9, 100.64.0.7")).toBe("100.64.0.7");
    expect(clientFromForwarded(["198.51.100.1", "100.64.0.7"])).toBe("100.64.0.7");
    expect(clientFromForwarded("100.64.0.7, <script>")).toBeUndefined();
    expect(clientFromForwarded(undefined)).toBeUndefined();
    expect(clientFromForwarded("")).toBeUndefined();
  });
  it("30 failures in 15 minutes lock for 15 minutes, for everyone; older failures age out", () => {
    const c = createSigninCap();
    let now = 1_000_000;
    for (let i = 0; i < 29; i++) c.fail(now += 1000);
    expect(c.lockedUntil(now)).toBeUndefined();
    c.fail(now);
    expect(c.lockedUntil(now)).toBe(now + 15 * 60_000);
    expect(c.lockedUntil(now + 15 * 60_000)).toBeUndefined();
    const d = createSigninCap();
    now = 0;
    for (let i = 0; i < 29; i++) d.fail(now += 1000);
    now += 15 * 60_000; // the 29 age out
    d.fail(now);
    expect(d.lockedUntil(now)).toBeUndefined();
  });
});
