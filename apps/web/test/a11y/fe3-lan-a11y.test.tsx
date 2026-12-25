// Next 1 [automapal-orcie-fe-3]: Settings → Connections → Home network. The HTTPS row says its level in words (a named mark,
// as in the Doctor panel), its fix line starts with "Fix: ", and each address list is named by the line that introduces it.
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLan, type Api, type DoctorCheck } from "../../src/api";
import { LanSection } from "../../src/LanSection";
import { setLocale } from "../../src/i18n";

afterEach(() => setLocale("en"));

const row = (level: DoctorCheck["level"]): DoctorCheck => ({
  id: "lan-https", code: "lan-https.not_linked", name: "Home network HTTPS", level,
  detail: "needs this server linked to the Automapal cloud; the plain http link works meanwhile",
  fix: "Run `sudo orcie connect` on the server.",
}) as DoctorCheck;
const mk = (lan: unknown, check?: DoctorCheck) =>
  ({ lan: vi.fn(async () => normalizeLan(lan)), doctor: vi.fn(async () => (check ? [check] : [])) }) as unknown as Api;
const plain = { on: true, port: 7900, addresses: ["http://192.168.1.20:7900", "http://[fd12:3456::20]:7900"], names: [], skipped: [], dropped: 0 };

describe("fe3-lan-https-level", () => {
  it.each([["warn", "Warning"], ["fail", "Failed"], ["ok", "Passed"]] as const)("a %s row has a mark named %s", async (level, name) => {
    render(<LanSection api={mk(plain, row(level))} onSignedOut={() => undefined} />);
    const r = await screen.findByTestId("lan-https");
    expect(within(r).getByRole("img", { name })).toBeInTheDocument();
  });

  it("zh-CN: the mark is named in Chinese and the fix starts with 修复：", async () => {
    setLocale("zh-CN");
    render(<LanSection api={mk(plain, row("warn"))} onSignedOut={() => undefined} />);
    const r = await screen.findByTestId("lan-https");
    expect(within(r).getByRole("img", { name: "警告" })).toBeInTheDocument();
    expect(screen.getByTestId("lan-https-fix").textContent).toMatch(/^修复：/);
  });
});

describe("fe3-lan-https-fix-prefix", () => {
  it("the fix line starts with Fix: and keeps the command as code", async () => {
    render(<LanSection api={mk(plain, row("warn"))} onSignedOut={() => undefined} />);
    const fix = await screen.findByTestId("lan-https-fix");
    expect(fix.textContent).toBe("Fix: Run sudo orcie connect on the server.");
    expect(fix.querySelector("code")).toHaveTextContent("sudo orcie connect");
  });
});

describe("fe3-lan-lists-named", () => {
  it("plain http: the address list is named by the 'on' line", async () => {
    render(<LanSection api={mk(plain)} onSignedOut={() => undefined} />);
    const list = await screen.findByTestId("lan-addresses");
    expect(list).toHaveAccessibleName(/7900/);
    expect(screen.getByRole("list", { name: /7900/ })).toBe(list);
  });

  it("https: the link list and the other-addresses list each have their own name (zh-CN too)", async () => {
    for (const loc of ["en", "zh-CN"] as const) {
      setLocale(loc);
      const r = render(<LanSection api={mk({ ...plain, tls: { name: "orcie-box.lan.orcie.automapal.com" } })} onSignedOut={() => undefined} />);
      const link = within(await screen.findByTestId("lan-https-link")).getByRole("list");
      const others = screen.getByTestId("lan-addresses");
      expect(link).toHaveAccessibleName(loc === "en" ? /Use this link on your home network/ : /在家庭网络中请使用这个链接/);
      expect(others).toHaveAccessibleName(loc === "en" ? /The same Orcie by address/ : /也可以用地址打开同一个 Orcie/);
      expect(others).not.toHaveAccessibleName(link.textContent ?? "");
      r.unmount();
    }
  });
});
