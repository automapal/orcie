// #670 acceptance audit (Q59) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is. A plain `it`
// is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it. Criteria 1–2 are the backend
// wants: the relay's gate and GET /api/cloud read one switch, and a test toggles it and checks the relay's answer (read from the
// server sources and test, since the end-to-end run through a real relay lives in c1-instance.test.ts). Criteria 3–7 render
// Settings → Cloud in en and zh-CN.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, type CloudStatus } from "../../src/api";
import { CloudSection } from "../../src/CloudSection";
import { NAME_DOMAIN } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const ROOT = resolve(__dirname, "../../../..");
const src = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const BASE = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: `https://ann.${NAME_DOMAIN}` } as const;
const TUNNELS = ["on", "connecting", "error", "off"] as const;
const ACCESS = [true, false, undefined] as const;

function shown(states: CloudStatus[], set = vi.fn(async (_on: boolean) => true)) {
  let i = 0;
  const api = { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(), cloudClaimName: vi.fn(), cloudSetAccess: set };
  render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
  return { set, api };
}
const status = (tunnel: (typeof TUNNELS)[number], cloudAccess: boolean | undefined) =>
  ({ ...BASE, tunnel, ...(cloudAccess === undefined ? {} : { cloudAccess }) }) as CloudStatus;

describe("#670 audit: the server's switch and the relay's answer", () => {
  it("1. the relay's gate and GET /api/cloud read the same switch, so Settings shows what the relay enforces", () => {
    const server = src("packages/server/src/adapters/http/server.ts");
    expect(server).toContain("enabled: () => cloudStore.cloudAccess()");
    expect(server).toContain("cloudAccess: cloudStore.cloudAccess(),");
    const relay = src("packages/relay/src/client.ts");
    // The relay client asks the switch on every request, not once at connect, so a toggle takes effect on the open tunnel.
    expect(relay.match(/if \(o\.enabled && !o\.enabled\(\)\)/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("2. a test toggles access and checks the relay's answer, live and after a restart", () => {
    const test = src("packages/server/test/cloud/c1-instance.test.ts");
    expect(test).toContain("#670: the switch, GET /api/cloud and the relay's answer agree");
    expect(test).toContain("its cloud access is turned off");
    expect(test).toMatch(/await put\(false\); await agree\(false\)/);
    expect(test).toMatch(/await put\(false\); await restart\(\); await agree\(false\)/);
  });

  it("3. the web client keeps the server's switch (a boolean only), so an off switch never reads as on", async () => {
    const bodies = [{ cloudAccess: false }, { cloudAccess: true }, {}, { cloudAccess: "false" }];
    let i = 0;
    const f = vi.fn(async () => new Response(JSON.stringify({ offered: true, registered: true, ...bodies[i++] }), { status: 200, headers: { "content-type": "application/json" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    const got = [];
    for (const _ of bodies) got.push((await api.cloudStatus()).cloudAccess);
    expect(got).toEqual([false, true, undefined, undefined]);
  });
});

describe.each(["en", "zh-CN"] as const)("#670 audit: Settings → Cloud (%s)", (locale) => {
  const use = () => act(() => setLocale(locale));

  it("4. the tunnel line never claims reachable; \"Exposed: reachable\" shows only with the switch on and the tunnel up", async () => {
    use();
    const exposed = t("settings.cloud.access.exposed");
    for (const tunnel of TUNNELS) for (const access of ACCESS) {
      shown([status(tunnel, access)]);
      const line = await screen.findByTestId("cloud-tunnel");
      expect(line.textContent).not.toBe(exposed);
      if (tunnel === "on") expect(line.textContent).toBe(t("settings.cloud.tunnel.on"));
      const hint = screen.getByTestId("cloud-access-hint").textContent;
      expect([tunnel, access, hint === exposed]).toEqual([tunnel, access, tunnel === "on" && access !== false]);
      cleanup();
    }
    // The tunnel-on line says only that the relay link is up, not that visitors get in.
    expect(en["settings.cloud.tunnel.on"]).not.toMatch(/reachable/i);
  });

  it("5. one button, Expose it to the cloud / Hide it from the cloud, not a checkbox; pressing it flips the switch", async () => {
    use();
    const { set } = shown([status("on", false), status("on", true), status("on", false)]);
    const row = await screen.findByTestId("cloud-access-row");
    expect(within(row).queryByRole("checkbox")).toBeNull();
    expect(row.querySelector("input")).toBeNull();
    const btn = within(row).getByRole("button");
    expect(btn).toBe(screen.getByTestId("cloud-access"));
    expect(btn).toHaveTextContent(t("settings.cloud.access.expose"));
    fireEvent.click(btn);
    await waitFor(() => expect(set).toHaveBeenLastCalledWith(true));
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveTextContent(t("settings.cloud.access.hide")));
    fireEvent.click(screen.getByTestId("cloud-access"));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith(false));
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveTextContent(t("settings.cloud.access.expose")));
  });

  it("6. a status line says what visitors get: Exposed: reachable at … / Hidden: a plain page, announced as a status", async () => {
    use();
    for (const [access, key, state] of [[true, "settings.cloud.access.exposed", "exposed"], [false, "settings.cloud.access.hidden", "hidden"]] as const) {
      shown([status("on", access)]);
      const hint = await screen.findByTestId("cloud-access-hint");
      expect(hint).toHaveTextContent(t(key));
      expect(hint).toHaveAttribute("role", "status");
      expect(screen.getByTestId("cloud-access-row")).toHaveAttribute("data-state", state);
      cleanup();
    }
    expect(en["settings.cloud.access.exposed"]).toMatch(/^Exposed: reachable at this address/);
    expect(en["settings.cloud.access.hidden"]).toMatch(/^Hidden: the address shows one plain page/);
  });

  it("7. every #670 string has its own text in both languages", () => {
    use();
    const keys: string[] = ["expose", "hide", "exposed", "exposedNotYet", "hidden"].map((k) => `settings.cloud.access.${k}`).concat("settings.cloud.tunnel.on");
    for (const k of keys) {
      const e = (en as unknown as Record<string, string>)[k], z = (zh as unknown as Record<string, string>)[k];
      expect([k, typeof e, typeof z]).toEqual([k, "string", "string"]);
      expect([k, z === e, /[一-鿿]/.test(z!)]).toEqual([k, false, true]);
      expect(t(k as Parameters<typeof t>[0])).toBe(locale === "en" ? e : z);
    }
  });
});
