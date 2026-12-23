// #182 [automapal-orcie-fe-4]: Settings → Connections shows the home-network HTTPS state from the doctor's `lan-https` row.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, DoctorCheck } from "../../src/api";
import { normalizeLan } from "../../src/api";
import { LanSection } from "../../src/LanSection";
import { setLocale } from "../../src/i18n";

const ON = { on: true, port: 7900, addresses: ["http://192.168.1.20:7900"], names: [], skipped: [], dropped: 0 };
const row = (code: DoctorCheck["code"], level: DoctorCheck["level"], detail: string, extra: Partial<DoctorCheck> = {}): DoctorCheck =>
  ({ id: "lan-https", code, name: "Home network HTTPS", level, detail, ...extra }) as DoctorCheck;
const mkApi = (lan: unknown, doctor: () => Promise<DoctorCheck[] | undefined>) =>
  ({ lan: vi.fn(async () => normalizeLan(lan)), doctor: vi.fn(doctor) }) as unknown as Api & { doctor: ReturnType<typeof vi.fn> };

afterEach(() => setLocale("en"));

describe("#182 home-network HTTPS on Connections", () => {
  it("ok: shows the doctor's detail, no fix", async () => {
    const api = mkApi(ON, async () => [row("lan-https.ok", "ok", "serving, certificate good for 60 more days", { params: { days: 60 } })]);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    const el = await screen.findByTestId("lan-https");
    expect(el).toHaveTextContent("HTTPS: serving, certificate good for 60 more days.");
    expect(el).toHaveAttribute("data-level", "ok");
    expect(screen.queryByTestId("lan-https-fix")).toBeNull();
  });
  it("not linked: shows the detail and the fix, with the command as code", async () => {
    const api = mkApi(ON, async () => [{ id: "disk", code: "disk.free", name: "Disk", level: "ok", detail: "x" } as DoctorCheck,
      row("lan-https.not_linked", "warn", "needs this server linked to the Automapal cloud; the plain http link works meanwhile", { fix: "Run `sudo orcie connect` on the server." })]);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    const el = await screen.findByTestId("lan-https");
    expect(el).toHaveAttribute("data-level", "warn");
    expect(el.querySelector("p")).toHaveTextContent(/^HTTPS: needs this server linked .* works meanwhile\.$/);
    expect(screen.getByTestId("lan-https-fix").querySelector("code")).toHaveTextContent("sudo orcie connect");
  });
  it("zh-CN: the code's words in Chinese", async () => {
    setLocale("zh-CN");
    const api = mkApi(ON, async () => [row("lan-https.queued", "warn", "the certificate is queued (a weekly limit); the plain http link works meanwhile", { fix: "Nothing to do: it goes on by itself." })]);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("lan-https")).toHaveTextContent("HTTPS：证书正在排队（每周有数量限制）");
  });
  it("off: doesn't ask the doctor and shows no HTTPS line", async () => {
    const api = mkApi({ ...ON, on: false }, async () => [row("lan-https.ok", "ok", "serving")]);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("lan-off");
    expect(api.doctor).not.toHaveBeenCalled();
    expect(screen.queryByTestId("lan-https")).toBeNull();
  });
  it("no row, doctor not served, or doctor failing: the section stays as it was", async () => {
    for (const doctor of [async () => [], async () => undefined, async () => { throw new Error("boom"); }]) {
      const api = mkApi(ON, doctor);
      const { unmount } = render(<LanSection api={api} onSignedOut={() => undefined} />);
      await screen.findByTestId("lan-addresses");
      await vi.waitFor(() => expect(api.doctor).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByTestId("lan-https")).toBeNull();
      expect(screen.queryByTestId("lan-error")).toBeNull();
      unmount();
    }
  });
  it("serving: the https://<name>:<port> link is listed first, before the by-address list", async () => {
    const lan = { ...ON, addresses: ["https://192.168.1.20:7900"], tls: { name: "Ann.lan.orcie.automapal.com" } };
    const api = mkApi(lan, async () => [row("lan-https.ok", "ok", "serving")]);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    const link = await screen.findByTestId("lan-https-link");
    expect(link).toHaveTextContent("Use this link on your home network:");
    expect(link.querySelector("code")).toHaveTextContent(/^https:\/\/ann\.lan\.orcie\.automapal\.com:7900$/);
    const list = screen.getByTestId("lan-addresses");
    expect(list).toHaveTextContent("https://192.168.1.20:7900");
    expect(link.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.querySelector("a")).toBeNull(); // D136: plain text, never a link element
    expect(screen.getByTestId("lan-how")).toHaveTextContent(/^The https address is encrypted; the http one isn't\./);
  });
  it("not serving, or a bad name or port: no https link", async () => {
    for (const lan of [ON, { ...ON, on: false, tls: { name: "a.lan.orcie.automapal.com" } }, { ...ON, tls: { name: "evil.com/x" } }, { ...ON, tls: { name: "localhost" } }, { ...ON, port: 0, tls: { name: "a.lan.orcie.automapal.com" } }]) {
      expect(normalizeLan(lan).httpsLink).toBeUndefined();
    }
    const api = mkApi(ON, async () => []);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("lan-addresses");
    expect(screen.queryByTestId("lan-https-link")).toBeNull();
    expect(screen.getByTestId("lan-how")).toHaveTextContent(/^Not encrypted\./);
  });
  it("zh-CN: the https link line in Chinese", async () => {
    setLocale("zh-CN");
    const api = mkApi({ ...ON, tls: { name: "a.lan.orcie.automapal.com" } }, async () => []);
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("lan-https-link")).toHaveTextContent("在家庭网络中请使用这个链接");
    expect(screen.getByTestId("lan-how")).toHaveTextContent("https 地址是加密的");
  });
});
