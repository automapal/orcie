// #1794 slice 1 [automapal-orcie-be-2]: files over a chat channel (docs/design/d1794-channel-files.md §2, §3, §4, §6, §8, §11.7):
// the numbers, codes, type lists, attachment states and protocol fields, as the one copy the host and the SDK share.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  FILE_LIMITS, PLUGIN_AGENT_LIMITS, PLUGIN_CHANNEL_DELIVER_ERRORS, PLUGIN_CHANNEL_FILE_IN_CODES,
  PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_CHANNEL_FILE_OUT_CODES, PLUGIN_CHANNEL_FILE_TYPES, PLUGIN_FETCH_FILE_ERRORS, ATTACHMENT_STATES,
  channelFileMediaType, channelFileTypeClass,
  type AttachmentState, type PluginChannelDeliverFile, type PluginChannelReplyFile, type PluginChatChannelEntry,
  type PluginChatChannelFiles, type PluginFetchPart, type PluginFetchRequest, type PluginFetchResult, type PluginHostCalls,
  type PluginPluginCalls, type MessageAttachment, type ChannelHeldFilesView, M1_ROUTES,
} from "../src/index.js";

const MB = 1024 * 1024;

describe("channel file limits (§11.7)", () => {
  it("holds the design's numbers next to PLUGIN_AGENT_LIMITS", () => {
    expect(PLUGIN_AGENT_LIMITS).toBeDefined();
    expect(PLUGIN_CHANNEL_FILE_LIMITS).toEqual({
      maxBytesMin: 1024, maxBytes: 25 * MB, bindingBytesDefault: 10 * MB,
      filesPerMessage: 10, keyChars: 512,
      inFilesPerDay: 50, inBytesPerDay: 200 * MB, storedBytes: 1024 * MB,
      saveRefTtlMs: 2 * 60 * 1000, transferTimeoutMs: 60_000, stalledMs: 2 * 60 * 1000, retryAfterMs: 30_000,
      downloadsPerInstall: 4, pendingPerBinding: 20, heldMs: 7 * 24 * 60 * 60 * 1000, scanWaitMs: 60_000,
      textQuoteBytes: 32 * 1024, turnWaitMs: 60_000,
      outFilesPerHour: 20, outBytesPerDay: 200 * MB,
      revokeCutMs: 5000,
    });
  });
  it("never goes past the file store's own limits", () => {
    expect(PLUGIN_CHANNEL_FILE_LIMITS.maxBytes).toBe(FILE_LIMITS.maxBytes);
    expect(PLUGIN_CHANNEL_FILE_LIMITS.filesPerMessage).toBe(FILE_LIMITS.attachmentsPerMessage);
    expect(PLUGIN_CHANNEL_FILE_LIMITS.bindingBytesDefault).toBeLessThanOrEqual(PLUGIN_CHANNEL_FILE_LIMITS.maxBytes);
  });
});

describe("channel file codes (§3, §6, §8)", () => {
  it("names the inbound codes of channel.file_in", () => {
    expect(PLUGIN_CHANNEL_FILE_IN_CODES).toEqual([
      "files_off", "quota", "too_large", "size_mismatch", "bad_type", "busy", "fetch_failed", "stalled", "expired", "revoked", "scan_infected", "deleted",
    ]);
  });
  it("names the outbound refusals of channel.file_out, plus limited", () => {
    expect(PLUGIN_CHANNEL_FILE_OUT_CODES).toEqual(["files_off", "not_bound_room", "not_ready", "too_large", "bad_type", "holds_secret", "limited"]);
  });
  it("names what a saveTo, bodyFile or multipart fetch refuses with", () => {
    expect(PLUGIN_FETCH_FILE_ERRORS).toEqual(["save_used", "file_scope", "too_large", "revoked"]);
  });
  it("adds too_many_files and bad_file to channel.deliver's d1662 codes: too many files[] entries, or one that isn't {key, name, size?, contentType?}", () => {
    expect(PLUGIN_CHANNEL_DELIVER_ERRORS).toEqual([
      "not_granted", "wrong_tenant", "unbound_group", "revoked", "no_agent", "no_room", "sender_blocked", "sender_not_allowed",
      "unverified", "wrong_binding", "events_full", "too_long", "holds_secret", "empty", "rate_limited", "too_many_files", "bad_file",
    ]);
  });
});

describe("channel file types (§4.2 step 4)", () => {
  it("lists let in, held and always blocked", () => {
    expect(PLUGIN_CHANNEL_FILE_TYPES).toEqual({
      in: ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"],
      held: ["application/zip", "application/gzip"],
      blocked: ["application/octet-stream"],
    });
  });
  it("matches on the media type alone, parameters dropped and lower-cased", () => {
    expect(channelFileMediaType("text/plain; charset=utf-8")).toBe("text/plain");
    expect(channelFileMediaType(" Image/PNG ")).toBe("image/png");
    expect(channelFileMediaType("APPLICATION/PDF;x=1;y=2")).toBe("application/pdf");
    expect(channelFileTypeClass("text/plain; charset=utf-8")).toBe("in");
    expect(channelFileTypeClass("image/jpeg")).toBe("in");
    expect(channelFileTypeClass("application/zip")).toBe("held");
    expect(channelFileTypeClass("Application/GZIP")).toBe("held");
  });
  it("blocks octet-stream and anything not on a list, so nothing unknown is ever let in", () => {
    for (const t of ["application/octet-stream", "text/html", "image/svg+xml", "application/xml", "", "garbage", "text/plainx", "xtext/plain"]) {
      expect(channelFileTypeClass(t), t).toBe("blocked");
    }
  });
  it("lets the owner move a held type to let in, but never a blocked one", () => {
    const owner = ["application/zip", "application/octet-stream", "text/html"];
    expect(channelFileTypeClass("application/zip", owner)).toBe("in");
    expect(channelFileTypeClass("application/gzip", owner)).toBe("held");
    expect(channelFileTypeClass("application/octet-stream", owner)).toBe("blocked");
    expect(channelFileTypeClass("text/html", owner)).toBe("blocked");
  });
});

describe("attachment states (§4.1)", () => {
  it("adds scanning, held and blocked; failed keeps its meaning", () => {
    expect(ATTACHMENT_STATES).toEqual(["ready", "fetching", "unavailable", "failed", "scanning", "held", "blocked"]);
    expectTypeOf<AttachmentState>().toEqualTypeOf<(typeof ATTACHMENT_STATES)[number]>();
  });
});

describe("protocol fields (§2, §3, §6)", () => {
  it("adds an optional files to the channel entry", () => {
    expectTypeOf<PluginChatChannelEntry["files"]>().toEqualTypeOf<PluginChatChannelFiles | undefined>();
    expectTypeOf<PluginChatChannelFiles>().toEqualTypeOf<{ readonly in: boolean; readonly out: boolean; readonly maxBytes: number }>();
  });
  it("adds files[] to channel.deliver", () => {
    expectTypeOf<PluginPluginCalls["channel.deliver"][0]["files"]>().toEqualTypeOf<readonly PluginChannelDeliverFile[] | undefined>();
    expectTypeOf<PluginChannelDeliverFile>().toEqualTypeOf<{ key: string; name: string; size?: number; contentType?: string }>();
  });
  it("adds channel.file_get, host to plugin", () => {
    expectTypeOf<PluginHostCalls["channel.file_get"]>().toEqualTypeOf<[
      // Q165 [automapal-orcie-be-3]: mode says cloud for a shared-mode binding.
      { bindingRef: string; key: string; saveRef: string; mode?: "cloud" | "own" }, { ok: true } | { error: { code: string } },
    ]>();
  });
  it("adds files[] to channel.reply, answered per file", () => {
    expectTypeOf<PluginHostCalls["channel.reply"][0]["files"]>().toEqualTypeOf<readonly PluginChannelReplyFile[] | undefined>();
    expectTypeOf<PluginChannelReplyFile>().toEqualTypeOf<{ fileRef: string; name: string; size: number; contentType: string }>();
    expectTypeOf<PluginHostCalls["channel.reply"][1]>().toEqualTypeOf<
      { ok: true; files?: readonly ({ ok: true } | { error: string })[] } | { error: { code: string } }
    >();
  });
  it("gives fetch one of body, saveTo, bodyFile or multipart, never two", () => {
    expectTypeOf<PluginPluginCalls["fetch"][0]>().toEqualTypeOf<PluginFetchRequest>();
    expectTypeOf<PluginPluginCalls["fetch"][1]>().toEqualTypeOf<PluginFetchResult>();
    const ok: PluginFetchRequest[] = [
      { url: "https://a.example/x", method: "GET" },
      { url: "https://a.example/x", method: "POST", body: "{}" },
      { url: "https://a.example/x", method: "GET", saveTo: "s" },
      { url: "https://a.example/x", method: "PUT", bodyFile: "f" },
      { url: "https://a.example/x", method: "POST", multipart: [{ name: "chat", value: "1" }, { name: "file", fileRef: "f", filename: "a.png" }] },
    ];
    expect(ok).toHaveLength(5);
    // @ts-expect-error body and saveTo together
    const two: PluginFetchRequest = { url: "u", method: "GET", body: "x", saveTo: "s" };
    // @ts-expect-error bodyFile and multipart together
    const three: PluginFetchRequest = { url: "u", method: "POST", bodyFile: "f", multipart: [] };
    // @ts-expect-error a part is a value or a file, not both
    const part: PluginFetchPart = { name: "n", value: "v", fileRef: "f", filename: "a" };
    expect([two, three, part]).toHaveLength(3);
  });
  it("answers a saveTo with the saved size and no body", () => {
    expectTypeOf<PluginFetchResult>().toEqualTypeOf<
      | { status: number; headers: Record<string, string>; body: string; size?: undefined }
      | { status: number; headers: Record<string, string>; size: number; body?: undefined }
    >();
  });
});

describe("held files and attachment marks (§4.3, §4.4, §6, §10 item 5) [automapal-orcie-fe-3]", () => {
  it("lists the held files routes under the binding, from the plugin page and from the room, owner only", () => {
    const want = [
      "GET /api/plugins/:id/channels/bindings/:bid/held-files",
      "POST /api/plugins/:id/channels/bindings/:bid/held-files/:fileId/let-in",
      "DELETE /api/plugins/:id/channels/bindings/:bid/held-files/:fileId",
      "GET /api/channels/bindings/:bid/held-files",
      "POST /api/channels/bindings/:bid/held-files/:fileId/let-in",
      "DELETE /api/channels/bindings/:bid/held-files/:fileId",
    ];
    for (const k of want) {
      const r = M1_ROUTES.find((x) => `${x.method} ${x.pattern}` === k);
      expect(r, k).toBeDefined();
      expect(r?.access, k).toBe("owner");
    }
  });
  it("carries the blocked code, the guest origin, the taint and the outbound mark on an attachment", () => {
    const guest: MessageAttachment = {
      url: "", contentType: "application/zip", name: "a.zip", size: 3, id: "f1", state: "blocked", code: "expired",
      origin: { senderRole: "guest", bindingId: "b1" }, tainted: true,
    };
    const out: MessageAttachment = { url: "/api/files/x", contentType: "image/png", name: "p.png", size: 1, notSent: { bindingId: "b1", code: "too_large", groupLabel: "Team" } };
    // @ts-expect-error only a guest is an origin
    const bad: MessageAttachment = { url: "", contentType: "t", name: "n", size: 1, origin: { senderRole: "member", bindingId: "b" } };
    // @ts-expect-error code is an inbound code
    const badCode: MessageAttachment = { url: "", contentType: "t", name: "n", size: 1, state: "blocked", code: "nope" };
    const deleted: MessageAttachment = { url: "", contentType: "application/zip", name: "a.zip", size: 3, state: "blocked", code: "deleted" };
    expect([guest, out, bad, badCode, deleted]).toHaveLength(5);
    expectTypeOf<ChannelHeldFilesView["files"][number]>().toHaveProperty("expiresAt").toEqualTypeOf<string>();
  });
});
