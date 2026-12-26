// @vitest-environment jsdom
// #473 [automapal-orcie-fe-4]: on Get started (opened over the sidebar) and the agent profile, Back sits beside the page heading,
// not in it, so the heading's name is only the title (as #470 did for Passwords, People and Needs). In en and zh-CN. Each case
// fails on main.
import { act, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditProfileForm } from "../../src/EditProfileForm";
import { GetStarted, type GetStartedState } from "../../src/GetStarted";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const fresh: GetStartedState = { twoFactorEnrolled: false, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
const profile = { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" };
const noop = () => undefined;

const PAGES: [string, () => ReactElement, () => string, () => string][] = [
  ["Get started", () => <GetStarted state={fresh} actions={{ onHire: noop }} onBack={noop} />, () => t("gs.title.welcome"), () => t("gs.back")],
  ["Profile", () => <EditProfileForm name="Ada" profile={profile} onSave={async () => undefined} onCancel={noop} />, () => t("profile.title", { name: "Ada" }), () => t("profile.back")],
];

describe.each(["en", "zh-CN"] as const)("Back beside the page heading (%s)", (locale) => {
  it.each(PAGES)("%s: the heading is only the title and Back is beside it", (_name, page, title, back) => {
    act(() => setLocale(locale));
    render(page());
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe(title());
    expect(within(h1).queryByRole("button")).toBeNull();
    const button = screen.getByRole("button", { name: back() });
    expect(button).toBe(screen.getByTestId("back"));
    expect(button.parentElement).toBe(h1.parentElement);
  });
});
