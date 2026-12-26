// #235 [automapal-orcie-fe]: the inline "Are you sure?" strip and the profile fields, for keyboard and screen-reader users in en
// and zh-CN. The strip is named by its question, puts focus on Cancel when it opens, leaves an Escape something inside already
// handled alone, holds Cancel and Escape while busy and says so in a status line that is always there; a busy confirm button
// stays focusable (aria-disabled) and turns back a press. Each profile field is named by its label and described by its hint;
// the count's live region is mounted before the count shows; a refused field is invalid, described by the error, and a section
// closed by hand opens again when the server refuses the field inside it.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { InlineConfirm } from "../../src/InlineConfirm";
import { Invites } from "../../src/Invites";
import { EMPTY_PROFILE, ProfileFields, type ProfileDraft } from "../../src/ProfileFields";
import type { AgentProfile } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const text = (ids: string | null) => (ids ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const BUSY = { en: "Working on it…", "zh-CN": "正在处理…" } as const;
const CANCEL = { en: "Cancel", "zh-CN": "取消" } as const;

function Strip({ busy = false, onCancel, inner }: { busy?: boolean; onCancel: () => void; inner?: boolean }) {
  return (
    <div>
      <button type="button" data-testid="elsewhere">Elsewhere</button>
      <InlineConfirm ask="Revoke ann@example.test?" cancelTestid="x-cancel" busy={busy} onCancel={onCancel}>
        <button type="button" className="danger" data-testid="x-confirm" aria-disabled={busy}>Revoke</button>
        {inner ? <input data-testid="x-inner" onKeyDown={(e) => { if (e.key === "Escape") e.preventDefault(); }} /> : null}
      </InlineConfirm>
    </div>
  );
}

describe.each(["en", "zh-CN"] as const)("#235 InlineConfirm and ProfileFields a11y (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("the strip is named by its question and focus lands on Cancel when it opens", () => {
    setup();
    render(<Strip onCancel={() => undefined} />);
    expect(screen.getByRole("group", { name: "Revoke ann@example.test?" })).toBeInTheDocument();
    const cancel = screen.getByTestId("x-cancel");
    expect(cancel).toHaveAccessibleName(CANCEL[lang]);
    expect(cancel).toHaveFocus();
  });

  it("Cancel and Escape cancel; an Escape handled inside (default prevented) does not", () => {
    setup();
    const onCancel = vi.fn();
    render(<Strip onCancel={onCancel} inner />);
    const inner = screen.getByTestId("x-inner");
    inner.focus();
    fireEvent.keyDown(inner, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    const confirm = screen.getByTestId("x-confirm");
    confirm.focus();
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    fireEvent.keyDown(confirm, { key: "Escape" });
    document.removeEventListener("keydown", outer);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled(); // the strip took it: a dialog or panel around it stays open
    fireEvent.click(screen.getByTestId("x-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("while busy, Cancel is aria-disabled, Cancel and Escape do nothing, and a status line that was already there says so", () => {
    setup();
    const onCancel = vi.fn();
    const { rerender } = render(<Strip onCancel={onCancel} />);
    const status = within(screen.getByRole("group")).getByRole("status");
    expect(status).toHaveTextContent("");
    rerender(<Strip busy onCancel={onCancel} />);
    expect(within(screen.getByRole("group")).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(BUSY[lang]);
    const cancel = screen.getByTestId("x-cancel");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    expect(cancel).not.toBeDisabled();
    fireEvent.click(cancel);
    fireEvent.keyDown(screen.getByTestId("x-confirm"), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    rerender(<Strip onCancel={onCancel} />);
    expect(status).toHaveTextContent("");
  });

  it("invites: the revoke confirm stays focusable while another change is out and turns back a press", async () => {
    setup();
    let finish: () => void = () => undefined;
    const createInvite = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const deleteInvite = vi.fn(async () => undefined);
    const now = Date.now();
    const invites = vi.fn(async () => [{ id: "aa11aa11aa11aa11", email: "ann@example.test", status: "open", createdAt: new Date(now - 86_400_000).toISOString(), expiresAt: new Date(now + 86_400_000).toISOString() }]);
    render(<Invites api={{ invites, createInvite, deleteInvite } as unknown as Api} rooms={[]} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-revoke"));
    fireEvent.click(screen.getByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "bo@example.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    const confirm = await screen.findByTestId("invite-revoke-confirm");
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    expect(confirm).not.toBeDisabled();
    confirm.focus();
    fireEvent.click(confirm);
    expect(confirm).toHaveFocus();
    expect(deleteInvite).not.toHaveBeenCalled();
    expect(screen.getByTestId("invite-revoke-cancel")).toHaveAttribute("aria-disabled", "true");
    await act(async () => { finish(); });
  });

  it("profile fields: named by their labels, described by their hints, with the count's live region mounted before the count", () => {
    setup();
    render(<ProfileFields value={EMPTY_PROFILE} onChange={() => undefined} />);
    for (const id of ["profile-role", "profile-description", "profile-skills", "profile-memory", "profile-instructions"]) {
      const el = screen.getByTestId(id);
      expect(el).toHaveAccessibleName(document.getElementById(`${id}-label`)!.textContent!);
      expect(text(el.getAttribute("aria-describedby"))).toBe(document.getElementById(`${id}-hint`)!.textContent);
      expect(el).not.toHaveAttribute("aria-invalid");
      expect(screen.queryByTestId(`${id}-count`)).toBeNull();
      expect(screen.getByTestId(`${id}-count-live`)).toHaveAttribute("aria-live", "polite");
    }
  });

  it("profile fields: an over-long or refused field is invalid and described by its count or the error", () => {
    setup();
    const long: ProfileDraft = { ...EMPTY_PROFILE, role: "x".repeat(61) };
    render(<><ProfileFields value={long} onChange={() => undefined} errorField="skills" errorId="err" /><p id="err">Too many skills.</p></>);
    const role = screen.getByTestId("profile-role");
    expect(role).toHaveAttribute("aria-invalid", "true");
    expect(within(screen.getByTestId("profile-role-count-live")).getByTestId("profile-role-count")).toHaveTextContent("61/60");
    expect(text(role.getAttribute("aria-describedby"))).toContain(t("profile.countOver", { n: 61, max: 60, extra: 1 })); // #463 [automapal-orcie-fe-4]: the count in words
    const skills = screen.getByTestId("profile-skills");
    expect(skills).toHaveAttribute("aria-invalid", "true");
    expect(text(skills.getAttribute("aria-describedby"))).toContain("Too many skills.");
    expect(text(screen.getByTestId("profile-description").getAttribute("aria-describedby"))).not.toContain("Too many skills.");
  });

  it("profile fields: a section closed by hand opens again when the server refuses the field inside it", () => {
    setup();
    let refuse: (f: keyof AgentProfile) => void = () => undefined;
    function Form() {
      const [value, setValue] = useState<ProfileDraft>({ ...EMPTY_PROFILE, instructions: "Be brief." });
      const [field, setField] = useState<keyof AgentProfile | undefined>(undefined);
      refuse = setField;
      return <ProfileFields value={value} onChange={setValue} errorField={field} errorId="err" collapseInstructions />;
    }
    render(<Form />);
    const section = screen.getByTestId("profile-instructions-section") as HTMLDetailsElement;
    expect(section.open).toBe(true);
    section.open = false; // closed by hand
    act(() => refuse("instructions"));
    expect(section.open).toBe(true);
    expect(screen.getByTestId("profile-instructions")).toHaveAttribute("aria-invalid", "true");
  });
});
