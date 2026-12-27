// #191 [automapal-orcie-frontend]: Settings → Account's language picker says, in a polite status, whether the new language was
// saved for the person's other browsers (or kept in this browser only), in the language just chosen, and focus stays on the
// picker. The account menu's colour group is labelled by its heading through a generated id.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { SettingsPage } from "../../src/SettingsPage";
import { Sidebar } from "../../src/Sidebar";

const api = (save: () => Promise<void>) => ({ authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []), saveLocale: vi.fn(save) }) as unknown as Api;
const mount = (a: Api) => render(<SettingsPage api={a} section="account" onSection={() => undefined} onSignedOut={() => undefined} linkPending={false} />);

afterEach(() => { setLocale("en"); });

describe("Settings language status (#191)", () => {
  it("a saved change says so in the new language, politely, and focus stays on the picker", async () => {
    setLocale("en");
    const a = api(async () => undefined);
    mount(a);
    const status = screen.getByTestId("settings-language-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();
    const pick = screen.getByTestId("settings-language");
    pick.focus();
    fireEvent.change(pick, { target: { value: "zh-CN" } });
    expect(a.saveLocale).toHaveBeenCalledWith("zh-CN");
    await waitFor(() => expect(status).toHaveTextContent("语言已保存"));
    expect(document.activeElement).toBe(screen.getByTestId("settings-language"));
  });

  it("a refused save says the language changed in this browser only", async () => {
    setLocale("en");
    mount(api(async () => { throw new Error("offline"); }));
    fireEvent.change(screen.getByTestId("settings-language"), { target: { value: "zh-CN" } });
    fireEvent.change(screen.getByTestId("settings-language"), { target: { value: "en" } });
    const status = screen.getByTestId("settings-language-status");
    await waitFor(() => expect(status).toHaveTextContent("in this browser only"));
    expect(status).toHaveClass("error");
  });
});

describe("account menu colours (#191)", () => {
  it("the swatch group is named by its heading", async () => {
    const props = { conversations: [], selectedId: undefined, onSelect: () => undefined, onSignOut: () => undefined } as unknown as Parameters<typeof Sidebar>[0];
    render(<Sidebar {...props} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    const group = screen.getByTestId("more-theme");
    const id = group.getAttribute("aria-labelledby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toHaveTextContent(/colou?rs/i);
    expect(screen.getAllByTestId("more-theme-option").filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(1);
  });
});
