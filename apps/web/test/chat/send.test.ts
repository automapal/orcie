import { describe, expect, it, vi } from "vitest";
import { ApiError, SignedOutError } from "../../src/api";
import { Outbox } from "../../src/outbox";
import { resend, sendMessage } from "../../src/send";

const ok = { message: { seq: 5 } };
const apiWith = (post: (...a: unknown[]) => Promise<unknown>) => ({ postMessage: vi.fn(post) }) as never;

describe("sendMessage", () => {
  it("keeps the message pending until the server confirms, then clears it", async () => {
    const outbox = new Outbox();
    let release!: () => void;
    const api = apiWith(() => new Promise((r) => { release = () => r(ok); }));
    const p = sendMessage(api, outbox, "r", "hi");
    expect(outbox.pending("r")).toHaveLength(1);
    release();
    await p;
    expect(outbox.pending("r")).toEqual([]);
  });
  it("posts the outbox's clientMessageId", async () => {
    const outbox = new Outbox();
    const api = apiWith(async () => ok);
    await sendMessage(api, outbox, "r", "hi");
    const body = (api as unknown as { postMessage: ReturnType<typeof vi.fn> }).postMessage.mock.calls[0]![1] as { clientMessageId: string; text: string };
    expect(body.text).toBe("hi");
    expect(body.clientMessageId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
  it("keeps a failed send visible and retryable", async () => {
    const outbox = new Outbox();
    await sendMessage(apiWith(async () => { throw new TypeError("network"); }), outbox, "r", "hi");
    expect(outbox.pending("r")[0]).toMatchObject({ text: "hi", state: "failed" });
  });
  it("retries with the same clientMessageId", async () => {
    const outbox = new Outbox();
    const calls: string[] = [];
    const flaky = apiWith(async (_c, body) => { calls.push((body as { clientMessageId: string }).clientMessageId); if (calls.length === 1) throw new ApiError(500); return ok; });
    await sendMessage(flaky, outbox, "r", "hi");
    const id = outbox.pending("r")[0]!.clientId;
    await resend(flaky, outbox, id);
    expect(calls[0]).toBe(calls[1]);
    expect(outbox.pending("r")).toEqual([]);
  });
  it("freezes the outbox when the session is gone", async () => {
    const outbox = new Outbox();
    await sendMessage(apiWith(async () => { throw new SignedOutError(); }), outbox, "r", "hi");
    expect(outbox.isFrozen()).toBe(true);
    expect(outbox.pending("r")[0]!.text).toBe("hi");
  });
  it("does nothing when the outbox is already frozen", async () => {
    const outbox = new Outbox();
    outbox.freeze();
    const api = apiWith(async () => ok);
    await sendMessage(api, outbox, "r", "hi");
    expect((api as unknown as { postMessage: ReturnType<typeof vi.fn> }).postMessage).not.toHaveBeenCalled();
  });
});
