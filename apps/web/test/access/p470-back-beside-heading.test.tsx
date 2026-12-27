// @vitest-environment jsdom
// #470 [automapal-orcie-fe-4]: on Passwords, People and Needs, Back sits beside the page heading, not in it, so the heading's
// name is only the page's title (as #465 did for the embedded enrol page). In en and zh-CN. Each case fails on main.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale, t, type TKey } from "../../src/i18n";
import { NeedsPage } from "../../src/NeedsPage";
import { PasswordsPage } from "../../src/PasswordsPage";
import { PeoplePage } from "../../src/PeoplePage";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

// Every call the pages make on load answers empty; Needs' requests answer an empty page.
const api = new Proxy({}, {
  get: (_o, k) => k === "then" ? undefined : k === "requests" ? async () => ({ requests: [], openCount: 0 }) : async () => [],
}) as unknown as Api;
const noop = () => undefined;

const PAGES: [string, () => ReactElement, TKey, TKey][] = [
  ["Passwords", () => <PasswordsPage api={api} agents={[]} agentsUse onSignedOut={noop} onBack={noop} />, "side.passwords", "passwords.back"],
  ["People", () => <PeoplePage api={api} onSignedOut={noop} onBack={noop} />, "side.people", "gs.back"],
  ["Needs", () => <NeedsPage api={api} agents={[]} changes={0} onOpenConversation={noop} onSignedOut={noop} onCount={noop} onBack={noop} />, "needs.title", "gs.back"],
];

describe.each(["en", "zh-CN"] as const)("Back beside the page heading (%s)", (locale) => {
  it.each(PAGES)("%s: the heading is only the title and Back is beside it", async (_name, page, title, back) => {
    act(() => setLocale(locale));
    render(page());
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument());
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent(new RegExp(`^${t(title)}$`));
    expect(within(h1).queryByRole("button")).toBeNull();
    const button = screen.getByRole("button", { name: t(back) });
    expect(button).toBe(screen.getByTestId("back"));
    expect(button.parentElement).toBe(h1.parentElement);
  });
});
