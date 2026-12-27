// Board #232 [automapal-orcie-fe-4]: the agent profile keeps keyboard focus when Save, Keep as mine or Clear disable themselves
// and fail, and when a cleared report takes its section away. packages/e2e/tests/profile-a11y.spec.ts walks the profile and
// the Edit agent dialog in a real browser, with axe, at 390 and 1280 px, in en and zh-CN.
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { EditProfileForm } from "../../src/EditProfileForm";

const profile = { role: "Writer", description: "Drafts posts", skills: "", startingMemory: "", instructions: "" } as never;
const AT = "2026-12-24T09:00:00Z";
/** Keyboard only: the control has focus when it is pressed, as it would for a Tab user. */
function press(el: HTMLElement): void {
  el.focus();
  fireEvent.click(el);
}
/** Press a control that is busy while it works. A natively disabled one loses focus to the page in a browser (focus fixup);
 * jsdom keeps it there, so this does what the browser does. #406: Save and Keep as mine are only aria-disabled while busy,
 * so they keep focus, as they do in a browser. */
async function pressBusy(el: HTMLElement): Promise<void> {
  press(el);
  await waitFor(() => expect(el.matches(":disabled") || el.getAttribute("aria-disabled") === "true").toBe(true));
  if (el.matches(":disabled")) el.blur();
}
/** A server that answers after a moment, so the control is seen disabled while it waits. */
const later = (fail?: Error) => new Promise<undefined>((ok, no) => setTimeout(() => (fail ? no(fail) : ok(undefined)), 30));

describe("profile: focus after a failed save, keep as mine and clear", () => {
  it("a save the server refuses for a field focuses that field; any other failure goes back to Save", async () => {
    const onSave = vi.fn()
      .mockImplementationOnce(() => later(new ApiError(400, "too_long", "role")))
      .mockImplementationOnce(() => later(new ApiError(500)));
    render(<EditProfileForm name="Ada" profile={profile} onSave={onSave} onCancel={() => undefined} />);
    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "Editor" } });
    await pressBusy(screen.getByTestId("profile-save"));
    await waitFor(() => expect(screen.getByTestId("profile-role")).toHaveFocus());
    expect(screen.getByTestId("form-error")).toHaveAttribute("role", "alert");
    await pressBusy(screen.getByTestId("profile-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("profile-save")).toHaveFocus());
  });
  it("a failed Keep as mine goes back to Keep as mine", async () => {
    const onSave = vi.fn(() => later(new ApiError(500)));
    render(<EditProfileForm name="Ada" profile={profile} profileBy={{ role: "p_pat" }} onSave={onSave} onCancel={() => undefined} />);
    await pressBusy(screen.getByTestId("profile-keep-mine"));
    await waitFor(() => expect(screen.getByTestId("form-error")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("profile-keep-mine")).toHaveFocus());
  });
  it("a cleared report hands focus to the job heading; a failed clear goes back to Clear", async () => {
    let fail = true;
    function Page() {
      const [report, setReport] = useState<{ text: string; at: string } | undefined>({ text: "Drafting", at: AT });
      return <EditProfileForm name="Ada" profile={profile} report={report} onSave={async () => undefined} onCancel={() => undefined}
        onClearReport={async () => { if (fail) { fail = false; await later(new ApiError(500)); } await later(); setReport(undefined); }} />;
    }
    render(<Page />);
    await pressBusy(screen.getByTestId("profile-report-clear"));
    await waitFor(() => expect(screen.getByTestId("profile-report-clear-error")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("profile-report-clear")).toHaveFocus());
    await pressBusy(screen.getByTestId("profile-report-clear"));
    await waitFor(() => expect(screen.queryByTestId("profile-report")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("profile-job")).toHaveFocus());
  });
});
