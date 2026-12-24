// [automapal-orcie-fe-3]: Org chart + HR a11y. axe flagged two things: the Edit dialog was a <form role="dialog"> (a form may
// not take that role), and the status dot had an aria-label on a plain <span> (no role, so the label was dropped).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusDot } from "../../src/Avatar";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { setLocale } from "../../src/i18n";
import { ApiError, managerConfirmOf } from "../../src/api";
import { useFocusAfter } from "../../src/focusAfter";
import { useState } from "react";

type SaveOrg = NonNullable<Parameters<typeof OrgChart>[0]["onSave"]>;

// jsdom lays nothing out, so every element has no boxes; the focus return only goes to an element that is shown.
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const ag = (id: string, manager?: string): OrgChartAgent => ({ id, name: id.toUpperCase(), status: "idle", dmId: `dm_${id}`, ...(manager ? { org: { manager } } : {}) });

describe("status dot", () => {
  it("is an image named for its status, in English and Chinese", () => {
    const { rerender } = render(<StatusDot status="unhealthy" />);
    expect(screen.getByRole("img")).toHaveAccessibleName("Not responding");
    act(() => setLocale("zh-CN"));
    rerender(<StatusDot status="working" />);
    expect(screen.getByRole("img")).toHaveAccessibleName("正在工作");
  });
  it("is hidden when the words beside it already say the status", () => {
    render(<StatusDot status="idle" decorative />);
    expect(screen.queryByRole("img")).toBeNull();
    const dot = screen.getByTestId("status-dot");
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).not.toHaveAttribute("aria-label");
  });
});

describe("org chart Edit dialog", () => {
  it("is a dialog that holds the form (not a form with role=dialog), and Escape puts focus back on Edit", async () => {
    render(<OrgChart agents={[ag("a"), ag("b", "a")]} onOpen={() => undefined} onSave={vi.fn(async () => undefined)} />);
    const edit = screen.getAllByTestId("org-edit")[1]!;
    edit.focus();
    fireEvent.click(edit);
    const dialog = screen.getByRole("dialog");
    expect(dialog.tagName).toBe("DIV");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("B");
    const form = screen.getByTestId("org-form");
    expect(form.tagName).toBe("FORM");
    expect(form).not.toHaveAttribute("role");
    expect(dialog).toContainElement(form);
    expect(screen.getByTestId("org-manager")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(edit).toHaveFocus());
  });
  it("still saves from the form inside the dialog", async () => {
    const save = vi.fn(async () => undefined);
    render(<OrgChart agents={[ag("a"), ag("b")]} onOpen={() => undefined} onSave={save} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[1]!);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "Core" } });
    await act(async () => { fireEvent.click(screen.getByTestId("org-save")); });
    expect(save).toHaveBeenCalledWith("b", { team: "Core" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// #293: Save turns disabled while saving and the confirm's buttons come and go, each of which dropped focus on <body>.
describe("org chart Edit dialog: focus after each action", () => {
  const confirmErr = () => new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: managerConfirmOf({ agents: [{ id: "b", name: "B" }] }) });
  const open = (save: SaveOrg) => {
    render(<OrgChart agents={[ag("a"), ag("b")]} onOpen={() => undefined} onSave={save} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[1]!);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "Core" } });
    const btn = screen.getByTestId("org-save");
    btn.focus(); // a click focuses the button in a browser; jsdom's click doesn't
    fireEvent.click(btn);
  };
  it("a refused save puts focus back on Save, beside the error", async () => {
    open(vi.fn(async () => { throw new ApiError(400, "bad_org"); }));
    expect(await screen.findByTestId("org-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("org-save")).toHaveFocus());
  });
  it("the manager confirm takes focus on its Cancel, and Cancel puts it back on Save", async () => {
    open(vi.fn(async () => { throw confirmErr(); }));
    await waitFor(() => expect(screen.getByTestId("org-confirm-no")).toHaveFocus());
    fireEvent.click(screen.getByTestId("org-confirm-no"));
    await waitFor(() => expect(screen.getByTestId("org-save")).toHaveFocus());
  });
  it("a confirmed save that fails puts focus on Save, and one asked again stays on the confirm", async () => {
    const save = vi.fn<SaveOrg>().mockRejectedValueOnce(confirmErr()).mockRejectedValueOnce(confirmErr()).mockRejectedValueOnce(new ApiError(400, "bad_org"));
    open(save);
    const yes = await screen.findByTestId("org-confirm-yes");
    yes.focus(); fireEvent.click(yes);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    // jsdom keeps focus on a button that turned disabled (a browser drops it, and it then goes to the confirm's Cancel).
    await waitFor(() => expect(screen.getByTestId("org-confirm")).toContainElement(document.activeElement as HTMLElement));
    const again = screen.getByTestId("org-confirm-yes");
    again.focus(); fireEvent.click(again);
    expect(await screen.findByTestId("org-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("org-save")).toHaveFocus());
  });
});

describe("focusAfter: a button that hides its own panel", () => {
  function Panel() {
    const [hidden, setHidden] = useState(false);
    const focusAfter = useFocusAfter();
    return (<>
      {hidden ? <button type="button" data-testid="show" onClick={() => setHidden(false)}>Show</button> : null}
      <aside hidden={hidden}><button type="button" data-testid="back" onClick={() => { setHidden(true); focusAfter({ testid: "show" }); }}>Back</button></aside>
    </>);
  }
  it("moves focus to the button that shows it again (the browser still reports the hidden one as focused)", async () => {
    render(<Panel />);
    const back = screen.getByTestId("back");
    back.focus(); fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId("show")).toHaveFocus());
  });
});
