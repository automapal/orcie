// #1794 slice 5b [automapal-orcie-fe-3] (docs/design/d1794-channel-files.md §4.3, §7, §10 item 5): a binding's held files, oldest
// first, where the owner lets a file in or deletes it (each asks once; the row goes and a status says so); and the type chip, which
// says in a word whether a type is let in, held or blocked, so it never rests on colour. The parser drops rows it can't trust.
// en + zh-CN.
// Fails on main: HeldFilesList.tsx, FileTypeChip.tsx, heldFiles.ts, the held-files* / file-type-chip testids and the
// files.held.* / files.type.* strings don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { HeldFilesList } from "../../src/HeldFilesList";
import { FileTypeChip } from "../../src/FileTypeChip";
import { heldAgeText, heldFilesOf } from "../../src/heldFiles";
import type { ChannelHeldFile } from "../../src/contract";

const B = "c".repeat(32);
const F1 = "f_" + "1".repeat(22);
const F2 = "f_" + "2".repeat(22);
const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const held = (over: Partial<ChannelHeldFile> = {}): ChannelHeldFile => ({
  id: F1, bindingId: B, conversationId: "c_1", seq: 7, name: "plan.zip", contentType: "application/zip", size: 3 * 1024 * 1024,
  senderLabel: "Wei", heldAt: "2026-12-13T09:00:00.000Z", expiresAt: "2026-12-20T09:00:00.000Z", ...over,
});
const fakeApi = (files: ChannelHeldFile[] = [held(), held({ id: F2, name: "notes.docx", heldAt: "2026-12-11T12:00:00.000Z",
  contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", senderLabel: "<b>Li</b>" })]) => ({
  heldFiles: vi.fn(async () => files),
  letInHeldFile: vi.fn(async () => {}),
  deleteHeldFile: vi.fn(async () => {}),
});

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

describe("#1794 heldFilesOf", () => {
  it("keeps good rows in order and drops rows with a bad id, binding or shape", () => {
    const good = held();
    expect(heldFilesOf({ files: [good, { ...good, id: "../x" }, { ...good, bindingId: "zz" }, { ...good, size: -1 }, { ...good, name: 3 }, null] }))
      .toEqual([good]);
    expect(heldFilesOf(undefined)).toBeUndefined();
    expect(heldFilesOf({ files: "x" })).toBeUndefined();
  });
  it("says the age in minutes, hours and days, in both languages", () => {
    expect(heldAgeText("2026-12-13T11:59:30.000Z", NOW)).toBe("just now");
    expect(heldAgeText("2026-12-13T11:59:00.000Z", NOW)).toBe("1 minute ago");
    expect(heldAgeText("2026-12-13T09:00:00.000Z", NOW)).toBe("3 hours ago");
    expect(heldAgeText("2026-12-11T12:00:00.000Z", NOW)).toBe("2 days ago");
    act(() => setLocale("zh-CN"));
    expect(heldAgeText("2026-12-11T12:00:00.000Z", NOW)).toBe("2 天前");
  });
});

describe("#1794 FileTypeChip", () => {
  it("says in a word whether a type is let in, held or blocked", () => {
    const { rerender } = render(<FileTypeChip type="image/png" />);
    const chip = screen.getByTestId("file-type-chip");
    expect(chip).toHaveAttribute("data-class", "in");
    expect(chip).toHaveTextContent("image/png");
    expect(chip).toHaveTextContent("let in");
    rerender(<FileTypeChip type="application/zip" />);
    expect(chip).toHaveAttribute("data-class", "held");
    expect(chip).toHaveTextContent("held");
    rerender(<FileTypeChip type="application/zip" letIn={["application/zip"]} />);
    expect(chip).toHaveAttribute("data-class", "in");
    rerender(<FileTypeChip type="application/x-msdownload" letIn={["application/x-msdownload"]} />);
    expect(chip).toHaveAttribute("data-class", "blocked");
    expect(chip).toHaveTextContent("blocked");
    act(() => setLocale("zh-CN"));
    rerender(<FileTypeChip type="application/zip" />);
    expect(chip).toHaveTextContent("暂扣");
  });
});

describe("#1794 HeldFilesList", () => {
  it("lists the held files oldest first as given, with size, type, sender as text and age", async () => {
    const api = fakeApi();
    render(<HeldFilesList api={api} bindingId={B} now={NOW} />);
    expect(screen.getByTestId("held-files-loading")).toBeInTheDocument();
    const rows = await screen.findAllByTestId("held-file");
    expect(api.heldFiles).toHaveBeenCalledWith(B);
    expect(screen.getByRole("region", { name: "Held files" })).toBe(screen.getByTestId("held-files"));
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual([F1, F2]);
    expect(within(rows[0]!).getByTestId("held-file-name")).toHaveTextContent("plan.zip");
    expect(rows[0]).toHaveTextContent("3.0 MB");
    expect(within(rows[0]!).getByTestId("file-type-chip")).toHaveAttribute("data-class", "held");
    expect(within(rows[0]!).getByTestId("held-file-age")).toHaveTextContent("3 hours ago");
    expect(within(rows[1]!).getByTestId("held-file-sender")).toHaveTextContent("<b>Li</b>");
    expect(rows[1]!.querySelector("b")).toBeNull();
    // Each button names its file for a screen reader.
    expect(within(rows[0]!).getByTestId("held-file-let-in")).toHaveAccessibleName("Let in plan.zip");
    expect(within(rows[0]!).getByTestId("held-file-delete")).toHaveAccessibleName("Delete plan.zip");
  });
  it("says when nothing waits", async () => {
    render(<HeldFilesList api={fakeApi([])} bindingId={B} now={NOW} />);
    expect(await screen.findByTestId("held-files-none")).toHaveTextContent("No files are waiting.");
    expect(screen.queryByRole("table")).toBeNull();
  });
  it("a failed load is an alert with Retry, which loads again", async () => {
    const api = fakeApi();
    api.heldFiles.mockRejectedValueOnce(new Error("down"));
    render(<HeldFilesList api={api} bindingId={B} now={NOW} />);
    const err = await screen.findByTestId("held-files-error");
    expect(err).toHaveAttribute("role", "alert");
    fireEvent.click(screen.getByTestId("held-files-retry"));
    expect(await screen.findAllByTestId("held-file")).toHaveLength(2);
    expect(api.heldFiles).toHaveBeenCalledTimes(2);
  });
  it("Let in asks once, then the row goes, a status says so and focus moves to the heading", async () => {
    const api = fakeApi();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<HeldFilesList api={api} bindingId={B} now={NOW} />);
    const [first] = await screen.findAllByTestId("held-file");
    fireEvent.click(within(first!).getByTestId("held-file-let-in"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("plan.zip"));
    expect(api.letInHeldFile).toHaveBeenCalledWith(B, F1);
    await waitFor(() => expect(screen.getAllByTestId("held-file")).toHaveLength(1));
    expect(screen.getByTestId("held-files-status")).toHaveTextContent("Let in: plan.zip");
    expect(document.activeElement).toBe(screen.getByTestId("held-files-title"));
  });
  it("Delete asks once; Cancel does nothing; a busy row takes one press", async () => {
    const api = fakeApi();
    let done!: () => void;
    api.deleteHeldFile.mockImplementation(() => new Promise<void>((r) => { done = r; }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    render(<HeldFilesList api={api} bindingId={B} now={NOW} />);
    const [, second] = await screen.findAllByTestId("held-file");
    const del = within(second!).getByTestId("held-file-delete");
    fireEvent.click(del);
    expect(api.deleteHeldFile).not.toHaveBeenCalled();
    fireEvent.click(del);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.deleteHeldFile).toHaveBeenCalledWith(B, F2);
    expect(del).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(del);
    expect(api.deleteHeldFile).toHaveBeenCalledTimes(1);
    await act(async () => { done(); });
    await waitFor(() => expect(screen.getAllByTestId("held-file")).toHaveLength(1));
    expect(screen.getByTestId("held-files-status")).toHaveTextContent("Deleted: notes.docx");
  });
  it("a refused action keeps the row and says why in an alert", async () => {
    const api = fakeApi();
    api.letInHeldFile.mockRejectedValueOnce(new Error("nope"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<HeldFilesList api={api} bindingId={B} now={NOW} />);
    const [first] = await screen.findAllByTestId("held-file");
    fireEvent.click(within(first!).getByTestId("held-file-let-in"));
    const err = await within(first!).findByTestId("held-file-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(screen.getAllByTestId("held-file")).toHaveLength(2);
  });
  it("in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    render(<HeldFilesList api={fakeApi()} bindingId={B} now={NOW} />);
    const [first] = await screen.findAllByTestId("held-file");
    expect(screen.getByTestId("held-files-title")).toHaveTextContent("暂扣的文件");
    expect(within(first!).getByTestId("held-file-let-in")).toHaveTextContent("放行");
    expect(within(first!).getByTestId("held-file-age")).toHaveTextContent("3 小时前");
  });
});
