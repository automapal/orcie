// @vitest-environment jsdom
// #406 [automapal-orcie-fe-4]: the profile fields and Settings → Tailscale for screen-reader users, in en and zh-CN.
// A profile field is named by its label only (the wrapping <label> used to fold its hint and the "45/60" count into the
// name); the hint describes it, and so do the count once over the limit and the form's error once the server refuses
// that field. Tailscale's "not pointing at Orcie" and "sign-in locked" warnings are alerts, like the funnel warning beside them.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeTailscale, type Api } from "../../src/api";
import type { AgentProfile } from "../../src/contract";
import { PROFILE_LIMITS } from "../../src/contract";
import { EditProfileForm } from "../../src/EditProfileForm";
import { TailscaleSection } from "../../src/TailscaleSection";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const PROFILE: AgentProfile = { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" };
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const described = (el: HTMLElement) => ids(el).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const named = (el: HTMLElement) => (el.getAttribute("aria-labelledby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

describe.each(["en", "zh-CN"] as const)("#406 profile fields (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("each field is named by its label alone and described by its hint", () => {
    setup();
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={async () => undefined} onCancel={() => undefined} />);
    for (const [testid, field] of [["profile-role", "role"], ["profile-description", "description"], ["profile-skills", "skills"],
      ["profile-instructions", "instructions"], ["profile-memory", "startingMemory"]] as const) {
      const el = screen.getByTestId(testid);
      expect(named(el), testid).toBe(t(`profile.field.${field}.label`));
      expect(described(el), testid).toBe(t(`profile.field.${field}.hint`));
    }
  });

  it("over the limit, the count describes the field too", () => {
    setup();
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={async () => undefined} onCancel={() => undefined} />);
    const role = screen.getByTestId("profile-role");
    fireEvent.change(role, { target: { value: "x".repeat(PROFILE_LIMITS.role + 1) } });
    expect(role).toHaveAttribute("aria-invalid", "true");
    expect(named(role)).toBe(t("profile.field.role.label"));
    // #463 [automapal-orcie-fe-4]: the count is described in words ("61 of 60 characters: 1 too many"), not "61/60".
    expect(described(role)).toContain(t("profile.countOver", { n: PROFILE_LIMITS.role + 1, max: PROFILE_LIMITS.role, extra: 1 }));
  });

  it("a refused field is described by the form's error, only that field, and focus moves from Save to it", async () => {
    setup();
    const onSave = vi.fn(async () => { throw new ApiError(400, "profile_too_long", "description"); });
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={onSave} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("profile-description"), { target: { value: "Writes the notes" } });
    screen.getByTestId("profile-save").focus();
    await act(async () => { fireEvent.click(screen.getByTestId("profile-save")); });
    const error = await screen.findByTestId("form-error");
    const desc = screen.getByTestId("profile-description");
    await waitFor(() => expect(document.activeElement).toBe(desc));
    expect(desc).toHaveAttribute("aria-invalid", "true");
    expect(ids(desc)).toContain(error.id);
    expect(ids(screen.getByTestId("profile-role"))).not.toContain(error.id);
  });

  it("while saving, Save keeps keyboard focus and a second press doesn't save twice", async () => {
    setup();
    let finish!: () => void;
    const onSave = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    render(<EditProfileForm name="Ada" profile={PROFILE} onSave={onSave} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    const save = screen.getByTestId("profile-save");
    save.focus();
    await act(async () => { fireEvent.click(save); });
    expect(save).toHaveTextContent(t("profile.saving"));
    expect(save).not.toBeDisabled();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(save);
    await act(async () => { fireEvent.click(save); });
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(save).not.toHaveAttribute("aria-disabled");
  });
});

describe.each(["en", "zh-CN"] as const)("#406 Tailscale (%s)", (lang) => {
  it("'not pointing here' and 'sign-in locked' are announced, like the funnel warning", async () => {
    act(() => setLocale(lang));
    const status = normalizeTailscale({ on: true, name: "orcie.tail1234.ts.net", pointsHere: false, funnel: false, lockedUntil: "2026-12-25T12:00:00Z" });
    const api = { tailscale: vi.fn(async () => status) } as unknown as Api;
    render(<TailscaleSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("tailscale-not-here")).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("tailscale-locked")).toHaveAttribute("role", "alert");
  });
});
