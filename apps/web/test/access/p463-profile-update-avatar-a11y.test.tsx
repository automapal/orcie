// #463 [automapal-orcie-fe-4]: ProfileFields, UpdateNotice and Avatar for screen-reader and sighted users, in en and zh-CN.
// The count near a field's limit says "characters" in words (the visible "61/60" is hidden), says how many too many once over,
// and that wording describes the field; a status dot shows its status as a tooltip, not only as a colour; the update notice is
// one status that is there before the answer and then says the version and the command.
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Api } from "../../src/api";
import { Avatar, StatusDot } from "../../src/Avatar";
import { EMPTY_PROFILE, ProfileFields, type ProfileDraft } from "../../src/ProfileFields";
import { UpdateNotice } from "../../src/UpdateNotice";
import { PROFILE_LIMITS } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });
const text = (ids: string | null) => (ids ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

function Form({ start }: { start: ProfileDraft }) {
  const [v, setV] = useState(start);
  return <ProfileFields value={v} onChange={setV} />;
}

describe.each(["en", "zh-CN"] as const)("#463 ProfileFields, UpdateNotice and Avatar a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("the count near the limit is said in words, and the numbers alone are hidden", () => {
    const max = PROFILE_LIMITS.role;
    render(<Form start={{ ...EMPTY_PROFILE, role: "a".repeat(max) }} />);
    const live = screen.getByTestId("profile-role-count-live");
    expect(within(live).getByTestId("profile-role-count")).toHaveAttribute("aria-hidden", "true");
    expect(within(live).getByTestId("profile-role-count-text")).toHaveTextContent(t("profile.count", { n: max, max }));
    expect(t("profile.count", { n: max, max })).not.toBe("profile.count");
    expect(screen.getByTestId("profile-role")).not.toHaveAttribute("aria-invalid");
  });

  it("over the limit, the field is described by how many too many", () => {
    const max = PROFILE_LIMITS.description;
    render(<Form start={{ ...EMPTY_PROFILE, description: "a".repeat(max + 3) }} />);
    const box = screen.getByTestId("profile-description");
    expect(box).toHaveAttribute("aria-invalid", "true");
    const words = t("profile.countOver", { n: max + 3, max, extra: 3 });
    expect(words).toContain("3");
    expect(text(box.getAttribute("aria-describedby"))).toContain(words);
    expect(text(box.getAttribute("aria-describedby"))).not.toContain(`${max + 3}/${max}`);
  });

  it("a status dot names its status for screen readers and as a tooltip", () => {
    render(<><StatusDot status="working" /><StatusDot status="unhealthy" /></>);
    for (const s of ["working", "unhealthy"] as const) {
      const dot = screen.getByRole("img", { name: t(`dot.${s}`) });
      expect(dot).toHaveAttribute("title", t(`dot.${s}`));
    }
  });

  it("the avatar and its dot stay hidden beside the name", () => {
    render(<Avatar name="automapal-orcie-lead" status="idle" />);
    const av = screen.getByTestId("avatar");
    expect(av).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("the update notice is one status, there first, that then says the version and the command", async () => {
    let answer: (v: { latest: string; command: string }) => void = () => undefined;
    const pending = new Promise<{ latest: string; command: string }>((r) => { answer = r; });
    const api = { updateStatus: () => pending } as unknown as Pick<Api, "updateStatus">;
    render(<UpdateNotice api={api} onSignedOut={() => undefined} />);
    const live = screen.getByTestId("update-notice-live");
    expect(live).toHaveAttribute("role", "status");
    expect(live).toBeEmptyDOMElement();
    await act(async () => { answer({ latest: "9.1.0", command: "orcie update" }); await Promise.resolve(); });
    const notice = await within(live).findByTestId("update-notice");
    expect(notice).toHaveTextContent(t("settings.update.available", { version: "9.1.0" }));
    expect(within(notice).getByTestId("update-notice-command")).toHaveTextContent("orcie update");
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
