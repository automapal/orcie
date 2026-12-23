import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { MessageBox, clearDrafts } from "../../src/MessageBox";
import { MessagePane } from "../../src/MessagePane";
import { QuickSwitcher, type SwitchItem } from "../../src/QuickSwitcher";
import type { MessageView, UploadedFile } from "../../src/contract";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const stored = (name: string): UploadedFile => ({ id: `f_${name.replace(/\W/g, "")}0000000000000000`.slice(0, 24), conversationId: "c1", url: "/api/files/f_x", contentType: "text/plain", name, size: 3 } as UploadedFile);

describe("files api (U10)", () => {
  it("uploads raw bytes with the name percent-encoded in the header and the CSRF token, and refuses an oversized file first", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : json({ id: "f_abcdefghijklmnopqrstuv", conversationId: "c1", url: "/api/files/f_abcdefghijklmnopqrstuv", contentType: "text/plain", name: "a b.txt", size: 3 }, 201); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.uploadFile("c1", new Blob(["abc"]), "a b\".txt");
    const [url, init] = calls.at(-1)!;
    expect(url).toBe("/api/files?conversationId=c1");
    const h = init!.headers as Record<string, string>;
    expect(h["X-Orcie-File-Name"]).toBe(encodeURIComponent("a b\".txt"));
    expect(h["X-CSRF-Token"]).toBe("t");
    const big = { size: 26 * 1024 * 1024 } as Blob;
    await expect(api.uploadFile("c1", big, "x")).rejects.toMatchObject({ status: 413 });
    await expect(api.uploadFile("../x", new Blob(["a"]), "x")).rejects.toThrow();
  });
  it("sends attachment ids with the message only when there are some", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const msg = { conversationId: "c1", seq: 1, senderId: "o", senderName: "O", senderRole: "owner", text: "x", createdAt: "2026-12-04T10:00:00Z", attachments: [] };
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : json({ message: msg }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.postMessage("c1", { text: "hi", clientMessageId: "11111111-1111-1111-1111-111111111111", attachmentIds: ["f_abcdefghijklmnopqrstuv"] });
    expect(JSON.parse(String(calls.at(-1)![1]!.body)).attachmentIds).toEqual(["f_abcdefghijklmnopqrstuv"]);
    await api.postMessage("c1", { text: "hi", clientMessageId: "11111111-1111-1111-1111-111111111111" });
    expect(JSON.parse(String(calls.at(-1)![1]!.body)).attachmentIds).toBeUndefined();
  });
});

describe("attach in the message box (U10)", () => {
  it("has no Attach without an uploader, uploads picked files as chips, and sends their ids", async () => {
    clearDrafts();
    const { rerender } = render(<MessageBox onSend={() => undefined} />);
    expect(screen.queryByTestId("composer-attach")).toBeNull();
    const onSend = vi.fn();
    const onUpload = vi.fn(async (file: File) => stored(file.name));
    rerender(<MessageBox onSend={onSend} onUpload={onUpload} />);
    const input = screen.getByTestId("composer-file") as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [new File(["abc"], "notes.txt")] } }); });
    await waitFor(() => expect(screen.getByTestId("file-chip")).toHaveAttribute("data-state", "done"));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onSend).toHaveBeenCalledWith("notes.txt", [stored("notes.txt").id]);
    expect(screen.queryByTestId("file-chip")).toBeNull();
  });
  it("shows a failed upload in its own words and lets it be removed", async () => {
    clearDrafts();
    render(<MessageBox onSend={() => undefined} onUpload={async () => { throw new ApiError(413, "too_large"); }} />);
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: [new File(["x"], "<b>big</b>.zip")] } }); });
    const chip = await screen.findByTestId("file-chip");
    expect(chip).toHaveAttribute("data-state", "failed");
    expect(chip).toHaveTextContent("Too large");
    expect(chip.querySelector("b")).toBeNull();
    fireEvent.click(screen.getByTestId("file-chip-remove"));
    expect(screen.queryByTestId("file-chip")).toBeNull();
  });
});

describe("storage full (U10, 3b02f42)", () => {
  it("gives the 507 disk_quota refusal its own words, apart from the per-file limit", async () => {
    clearDrafts();
    render(<MessageBox onSend={() => undefined} onUpload={async () => { throw new ApiError(507, "disk_quota"); }} />);
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: [new File(["x"], "a.txt")] } }); });
    const chip = await screen.findByTestId("file-chip");
    expect(chip).toHaveTextContent("Storage is full");
    expect(chip).not.toHaveTextContent("25 MB");
  });
});

describe("attachments in messages (U10)", () => {
  const m = (attachments: MessageView["attachments"]): MessageView => ({ conversationId: "c1", seq: 1, senderId: "a", senderName: "a", senderRole: "agent", text: "here", createdAt: "2026-12-04T10:00:00Z", attachments } as MessageView);
  it("shows an image inline only when the server's type is an inline image type, and links only the server's url", () => {
    render(<MessagePane conversationId="c1" isOwner messages={[m([
      { url: "/api/files/f_1", contentType: "image/png", name: "shot.png", size: 10 },
      { url: "/api/files/f_2", contentType: "image/svg+xml", name: "logo.svg", size: 10 },
      { url: "/api/files/f_3", contentType: "application/pdf", name: "photo.png", size: 2048 },
    ] as MessageView["attachments"])]} />);
    const imgs = Array.from(document.querySelectorAll(".post-files img"));
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["/api/files/f_1"]);
    expect(screen.getAllByTestId("attachment")[2]).toHaveTextContent("2 KB");
  });
});

describe("message search in the switcher (U9)", () => {
  it("adds message hits after a short pause, with the marked words highlighted as text", async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const search = vi.fn(async (): Promise<readonly SwitchItem[]> => [{ key: "m1", kind: "message", label: "ada", sub: "#design", snippet: "the <b>launch</b> plan", marks: [[4, 17]], run }]);
    render(<QuickSwitcher items={[]} onClose={() => undefined} searchMessages={search} />);
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "launch" } });
    expect(search).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(300); });
    vi.useRealTimers();
    const opt = await screen.findByTestId("quick-switch-option");
    expect(opt.querySelector("mark")!.textContent).toBe("<b>launch</b>");
    expect(opt.querySelector("b")).toBeNull();
    fireEvent.keyDown(screen.getByTestId("quick-switch-input"), { key: "Enter" });
    expect(run).toHaveBeenCalled();
  });
});

describe("review fixes (U9/U10)", () => {
  it("a message hit says which room it is from", async () => {
    const search = async (): Promise<readonly SwitchItem[]> => [{ key: "m1", kind: "message", label: "ada", sub: "#General", snippet: "deploy now", marks: [], run: () => undefined }];
    render(<QuickSwitcher items={[]} onClose={() => undefined} searchMessages={search} />);
    fireEvent.change(screen.getByTestId("quick-switch-input"), { target: { value: "deploy" } });
    expect(await screen.findByTestId("quick-switch-where", {}, { timeout: 15_000 })).toHaveTextContent("in #General");
  });
  it("files with no text and long names send as a count", async () => {
    clearDrafts();
    const onSend = vi.fn();
    render(<MessageBox onSend={onSend} onUpload={async (f: File) => stored(f.name)} />);
    const long = "a-very-long-file-name-that-goes-on-and-on-and-on.txt";
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: [new File(["a"], long), new File(["b"], "2" + long)] } }); });
    await waitFor(() => expect(screen.getAllByTestId("file-chip").every((c) => c.getAttribute("data-state") === "done")).toBe(true));
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onSend.mock.calls[0][0]).toBe("Sent 2 files");
  });
});

describe("file names and links (G5, QA's checklist)", () => {
  it("strips control and bidi characters from a shown name, and falls back to 'file'", async () => {
    const { displayFileName } = await import("../../src/fileName");
    expect(displayFileName("invoice\u202egpj.exe")).toBe("invoicegpj.exe");
    expect(displayFileName("in\u00advoice\u061c.pdf")).toBe("invoice.pdf");
    expect(displayFileName("a\u0000b\u200bc\u2066d\u2069\ufeff.txt")).toBe("abcd.txt");
    expect(displayFileName("  two   spaces\n.txt ")).toBe("two spaces .txt");
    expect(displayFileName("\u202e\u200f")).toBe("file");
  });
  it("links only an exact /api/files/<id> address", async () => {
    const { attachmentHref } = await import("../../src/fileName");
    expect(attachmentHref("/api/files/f_abcdefghijklmnopqrstuv")).toBe("/api/files/f_abcdefghijklmnopqrstuv");
    for (const bad of ["/api/files/../vault", "/api/files/x%2F..%2Fvault", "/api/files/f_a?x=1", "/api/files/f_a#x", "/api/files/", "/api/files/a/b",
      "/api/vault", "//evil.example/api/files/f_a", "https://evil.example/api/files/f_a", "/api/files/" + "a".repeat(65), "javascript:alert(1)"]) {
      expect(attachmentHref(bad), bad).toBeUndefined();
    }
  });
  it("a message shows a cleaned name and no link for a bad address", () => {
    const m = { conversationId: "c1", seq: 1, senderId: "o", senderName: "O", senderRole: "owner", text: "", createdAt: "2026-12-04T10:00:00Z",
      attachments: [{ id: "f_1", url: "/api/files/../vault", contentType: "text/plain", name: "re\u202eport.txt", size: 3 }] } as unknown as MessageView;
    render(<MessagePane conversationId="c1" messages={[m]} isOwner />);
    const a = screen.getByTestId("attachment");
    expect(a).toHaveTextContent("report.txt");
    expect(a.querySelector("a")).toBeNull();
  });
});

describe("drag and drop and paste (G5)", () => {
  const dt = (files: File[]) => ({ types: ["Files"], files, dropEffect: "none" });
  it("dropping files uploads them as chips, with a hint while dragging", async () => {
    clearDrafts();
    const onUpload = vi.fn(async (file: File) => stored(file.name));
    render(<MessageBox onSend={() => undefined} onUpload={onUpload} />);
    const form = screen.getByTestId("composer-input").closest("form")!;
    fireEvent.dragOver(form, { dataTransfer: dt([]) });
    expect(screen.getByTestId("composer-drop")).toHaveTextContent("Drop to attach");
    await act(async () => { fireEvent.drop(form, { dataTransfer: dt([new File(["a"], "a.txt"), new File(["b"], "b.txt")]) }); });
    expect(screen.queryByTestId("composer-drop")).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId("file-chip")).toHaveLength(2));
    expect(onUpload).toHaveBeenCalledTimes(2);
  });
  it("ignores a drag of text, and drops nothing without an uploader", async () => {
    clearDrafts();
    const { rerender } = render(<MessageBox onSend={() => undefined} onUpload={vi.fn(async (f: File) => stored(f.name))} />);
    const form = () => screen.getByTestId("composer-input").closest("form")!;
    fireEvent.dragOver(form(), { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(screen.queryByTestId("composer-drop")).toBeNull();
    rerender(<MessageBox onSend={() => undefined} />);
    fireEvent.dragOver(form(), { dataTransfer: dt([]) });
    expect(screen.queryByTestId("composer-drop")).toBeNull();
  });
  it("pasting a file attaches it; pasting text stays text", async () => {
    clearDrafts();
    const onUpload = vi.fn(async (file: File) => stored(file.name));
    render(<MessageBox onSend={() => undefined} onUpload={onUpload} />);
    const box = screen.getByTestId("composer-input");
    await act(async () => { fireEvent.paste(box, { clipboardData: { files: [new File(["png"], "image.png")], getData: () => "" } }); });
    await waitFor(() => expect(screen.getByTestId("file-chip")).toHaveAttribute("data-state", "done"));
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => "hello" } });
    expect(onUpload).toHaveBeenCalledTimes(1);
  });
  it("says how many files were left out past the per-message limit", async () => {
    clearDrafts();
    render(<MessageBox onSend={() => undefined} onUpload={vi.fn(async (f: File) => stored(f.name))} />);
    const many = Array.from({ length: 12 }, (_, i) => new File(["x"], `f${i}.txt`));
    await act(async () => { fireEvent.change(screen.getByTestId("composer-file"), { target: { files: many } }); });
    expect(screen.getByTestId("composer-left-out")).toHaveTextContent("2 files were left out");
    await waitFor(() => expect(screen.getAllByTestId("file-chip")).toHaveLength(10));
  });
});

describe("attachment cards", () => {
  it("a non-image is a download card with its kind, name, size and 'Download'; an image gets a caption", () => {
    const m = { conversationId: "c1", seq: 1, senderId: "o", senderName: "O", senderRole: "owner", text: "", createdAt: "2026-12-04T10:00:00Z",
      attachments: [
        { id: "f_1", url: "/api/files/f_abcdefghijklmnopqrstuv", contentType: "application/pdf", name: "plan.pdf", size: 2048 },
        { id: "f_2", url: "/api/files/f_bbcdefghijklmnopqrstuv", contentType: "image/png", name: "shot.png", size: 10 },
        { id: "f_3", url: "/api/files/f_cbcdefghijklmnopqrstuv", contentType: "application/octet-stream", name: "README", size: 5 },
      ] } as unknown as MessageView;
    render(<MessagePane conversationId="c1" messages={[m]} isOwner />);
    const [pdf, img, bare] = screen.getAllByTestId("attachment");
    expect(pdf).toHaveTextContent("PDF"); expect(pdf).toHaveTextContent("plan.pdf"); expect(pdf).toHaveTextContent("2 KB · Download");
    expect(pdf!.querySelector("a.file-card")).toHaveAttribute("download", "");
    expect(img!.querySelector("img")).toHaveAttribute("alt", "shot.png");
    expect(img).toHaveTextContent("shot.png");
    expect(bare).toHaveTextContent("FILE");
  });
});

describe("download card badge (QA on #77)", () => {
  it("comes from the type the server found in the bytes, never the name's extension", async () => {
    const { fileKind } = await import("../../src/MessageItem");
    expect(fileKind("application/pdf")).toBe("PDF");
    expect(fileKind("text/plain; charset=utf-8")).toBe("TXT");
    expect(fileKind("application/zip")).toBe("ZIP");
    expect(fileKind("application/octet-stream")).toBe("FILE");
    expect(fileKind("image/svg+xml")).toBe("FILE");
    expect(fileKind("")).toBe("FILE");
  });
});
