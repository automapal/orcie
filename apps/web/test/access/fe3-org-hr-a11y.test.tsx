// [automapal-orcie-fe-3]: Org chart + HR a11y. axe flagged two things: the Edit dialog was a <form role="dialog"> (a form may
// not take that role), and the status dot had an aria-label on a plain <span> (no role, so the label was dropped).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusDot } from "../../src/Avatar";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { setLocale } from "../../src/i18n";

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
