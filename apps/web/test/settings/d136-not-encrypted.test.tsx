// D136 (owner): on a plain-http network address the page says, on every screen, that it isn't encrypted, and Export and
// import (a passphrase, a bundle download) isn't offered there. Author: automapal-frontend-dev.
import { render, screen } from "@testing-library/react";
import { Api, ApiError, normalizeLan } from "../../src/api";
import { LanSection, LAN_TEXT } from "../../src/LanSection";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LAN_REFUSAL_TEXT, NEEDS_ENCRYPTED_TEXT, NOT_ENCRYPTED_TEXT, forbiddenText, lanRefusalText, mountNotEncryptedBanner, notEncrypted, unmountNotEncryptedBanner, localHintText } from "../../src/notEncrypted";
import { ExportImportSection } from "../../src/ExportImportSection";

const at = (protocol: string, hostname: string) => ({ protocol, hostname });
afterEach(() => { document.getElementById("not-encrypted")?.remove(); document.body.classList.remove("has-not-encrypted"); });

describe("D136 not encrypted", () => {
  it("plain http to another host is not encrypted; https and this machine are", () => {
    for (const h of ["192.168.1.20", "10.0.0.5", "orcie-box.local", "172.16.3.4", "[fd00::1]", "example.test"]) expect(notEncrypted(at("http:", h)), h).toBe(true);
    for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]", "LOCALHOST"]) expect(notEncrypted(at("http:", h)), h).toBe(false);
    expect(notEncrypted(at("https:", "192.168.1.20"))).toBe(false);
    expect(notEncrypted(at("https:", "orcie.example.test"))).toBe(false);
  });
  it("the banner is put first in the page once, as plain text, and not on this machine", () => {
    expect(mountNotEncryptedBanner(document, at("http:", "127.0.0.1"))).toBeUndefined();
    expect(document.getElementById("not-encrypted")).toBeNull();
    const bar = mountNotEncryptedBanner(document, at("http:", "192.168.1.20"))!;
    expect(bar.textContent).toBe(NOT_ENCRYPTED_TEXT);
    expect(bar.children).toHaveLength(0);
    expect(document.body.firstChild).toBe(bar);
    expect(bar.getAttribute("role")).toBe("status");
    expect(document.body.classList.contains("has-not-encrypted")).toBe(true);
    expect(mountNotEncryptedBanner(document, at("http:", "192.168.1.20"))).toBeUndefined(); // once
    expect(document.querySelectorAll("#not-encrypted")).toHaveLength(1);
    expect(bar.querySelector("button")).toBeNull(); // not dismissable
  });
  it("Export and import isn't offered over it: one line says why", () => {
    const api = { agents: vi.fn(async () => []), listExports: vi.fn(async () => []) } as unknown as Api;
    const { rerender } = render(<ExportImportSection api={api} onSignedOut={() => undefined} plain />);
    expect(screen.getByTestId("export-needs-encrypted")).toHaveTextContent(NEEDS_ENCRYPTED_TEXT);
    expect(screen.queryByTestId("export-open")).toBeNull();
    expect(screen.queryByTestId("import-open")).toBeNull();
    rerender(<ExportImportSection api={api} onSignedOut={() => undefined} plain={false} />);
    expect(screen.getByTestId("export-open")).toBeInTheDocument();
    expect(screen.queryByTestId("export-needs-encrypted")).toBeNull();
  });
  it("the server's via: lan shows the banner even where the URL check would not", () => {
    expect(mountNotEncryptedBanner(document, at("http:", "localhost"), true)?.textContent).toBe(NOT_ENCRYPTED_TEXT);
  });
});

describe("D136 LAN refusals", () => {
  it("each LAN code has its own words; any other 403 stays 'not allowed'", () => {
    for (const code of ["needs_encrypted_connection", "lan_owner_power", "lan_owner_only"] as const) {
      expect(lanRefusalText(new ApiError(403, code))).toBe(LAN_REFUSAL_TEXT[code]);
      // #671: the owner-power refusal also says what to do instead (the local address).
      if (code === "lan_owner_power") expect(forbiddenText(new ApiError(403, code))).toBe(`${LAN_REFUSAL_TEXT[code]} ${localHintText()}`);
      else expect(forbiddenText(new ApiError(403, code))).toBe(LAN_REFUSAL_TEXT[code]);
    }
    expect(LAN_REFUSAL_TEXT.needs_encrypted_connection).toBe(NEEDS_ENCRYPTED_TEXT);
    expect(forbiddenText(new ApiError(403))).toBe("You are not allowed to do that.");
    expect(forbiddenText(new ApiError(403, "toString"))).toBe("You are not allowed to do that.");
    expect(lanRefusalText(new ApiError(400, "lan_owner_power"))).toBeUndefined();
    expect(lanRefusalText(new Error("x"))).toBeUndefined();
  });
});

describe("D136 home-network line in Settings", () => {
  const lanApi = (lan: () => Promise<unknown>) => ({ lan: vi.fn(async () => normalizeLan(await lan())) }) as unknown as Api;
  it("normalizes GET /api/lan: only http://ip:port addresses, host names, whole numbers", () => {
    expect(normalizeLan(null)).toEqual({ on: false, addresses: [], names: [], skipped: [], dropped: 0 });
    const n = normalizeLan({ on: true, port: 7900, addresses: ["http://192.168.1.20:7900", "http://[fd00::1]:7900", "javascript:alert(1)", "https://x:1", "http://192.168.1.20:7900/x", 5],
      names: ["orcie-box.local", "bad name", "<b>"], skipped: [{ iface: "docker0", why: "bridge" }, { iface: "a b", why: "x" }, "x"], dropped: 3.5 });
    expect(n).toEqual({ on: true, port: 7900, addresses: ["http://192.168.1.20:7900", "http://[fd00::1]:7900"], names: ["orcie-box.local"], skipped: [{ iface: "docker0", why: "bridge" }], dropped: 0 });
    expect(normalizeLan({ on: "true", port: 70000, dropped: -1 })).toEqual({ on: false, addresses: [], names: [], skipped: [], dropped: 0 });
  });
  it("on: the addresses as plain text (not links), names, skipped, dropped, and how to change it", async () => {
    render(<LanSection api={lanApi(async () => ({ on: true, port: 7900, addresses: ["http://192.168.1.20:7900"], names: ["orcie-box.local"], skipped: [{ iface: "docker0", why: "bridge" }], dropped: 2 }))} onSignedOut={() => undefined} />);
    const list = await screen.findByTestId("lan-addresses");
    expect(list).toHaveTextContent("http://192.168.1.20:7900");
    expect(screen.getByTestId("lan-section").querySelector("a, button, input")).toBeNull(); // read-only
    expect(screen.getByTestId("lan-names")).toHaveTextContent("orcie-box.local");
    expect(screen.getByTestId("lan-skipped")).toHaveTextContent("docker0 (bridge)");
    expect(screen.getByTestId("lan-dropped")).toHaveTextContent(LAN_TEXT.dropped(2));
    expect(screen.getByTestId("lan-how")).toHaveTextContent("sudo orcie lan off"); // no `lan on`: setup runs it
    expect(screen.getByTestId("lan-on")).toHaveTextContent(LAN_TEXT.on(7900));
  });
  it("off, on with no address, and a refusal each say so", async () => {
    const { unmount } = render(<LanSection api={lanApi(async () => ({ on: false, port: 7900, addresses: [], names: [], skipped: [], dropped: 0 }))} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("lan-off")).toHaveTextContent(LAN_TEXT.off);
    expect(screen.queryByTestId("lan-addresses")).toBeNull();
    unmount();
    const r2 = render(<LanSection api={lanApi(async () => ({ on: true, addresses: [] }))} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("lan-on")).toHaveTextContent(LAN_TEXT.noAddress);
    r2.unmount();
    render(<LanSection api={lanApi(async () => { throw new ApiError(403, "lan_owner_only"); })} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("lan-error")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_only);
  });
});

describe("D136 via first (QA: a plain-http Tailscale address is encrypted by the tunnel)", () => {
  const sessionWith = async (via: unknown) => {
    const api = new Api({ fetch: (async () => new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", via }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch });
    await api.session();
    return api;
  };
  it("reads via: only local, public or lan; anything else is unknown", async () => {
    expect((await sessionWith("lan")).listener).toBe("lan");
    expect((await sessionWith("lan")).lanListener).toBe(true);
    expect((await sessionWith("public")).listener).toBe("public");
    expect((await sessionWith("local")).listener).toBe("local");
    expect((await sessionWith("LAN")).listener).toBeUndefined();
    expect((await sessionWith(undefined)).listener).toBeUndefined();
  });
  it("the URL check's banner goes away when the server says the listener isn't the LAN one", () => {
    mountNotEncryptedBanner(document, at("http:", "100.101.102.103"));
    expect(document.getElementById("not-encrypted")).not.toBeNull();
    unmountNotEncryptedBanner();
    expect(document.getElementById("not-encrypted")).toBeNull();
    expect(document.body.classList.contains("has-not-encrypted")).toBe(false);
    expect(document.body.style.getPropertyValue("--ne-h")).toBe("");
  });
  it("Export and import follows via first: public offers it even on a plain-http URL, lan hides it even on loopback", () => {
    const cards = (listener: string | undefined) => {
      const api = { listener, listExports: vi.fn(async () => []), agents: vi.fn(async () => []) } as unknown as Api;
      const r = render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor onSetUpTwoFactor={() => undefined} />);
      const hidden = screen.queryByTestId("export-needs-encrypted") !== null;
      r.unmount();
      return hidden;
    };
    expect(cards("lan")).toBe(true);
    expect(cards("public")).toBe(false);
    expect(cards("local")).toBe(false);
  });
});

