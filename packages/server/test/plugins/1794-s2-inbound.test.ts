// #1794 slice 2 [automapal-orcie-be-4]: the d1794 §10.2 inbound list. Fetch-level parts of items 1, 6 and 7 are in
// 1794-s2-fetch-save.test.ts; the type rules (items 2 to 5) are checked here on detectType + channelFileTypeClass. The
// end-to-end parts (quarantine, file_get, held and let in, taint, turn wait) are todo until that code lands in this PR.
import { describe, expect, it } from "vitest";
import { channelFileTypeClass } from "@orcie/contract";
import { detectType } from "../../src/domain/files.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const classOf = (head: Uint8Array, letIn: readonly string[] = []) => channelFileTypeClass(detectType(head), letIn);

describe("d1794 §10.2 inbound", () => {
  it.todo("1: an over-cap download stops at cap + 1 and leaves nothing in quarantine or the store");

  it("2: a PDF named .png is typed by its bytes as a PDF and let in", () => {
    const pdf = bytes("%PDF-1.7\n%âãÏÓ\n");
    expect(detectType(pdf)).toBe("application/pdf");
    expect(classOf(pdf)).toBe("in");
  });
  it.todo("2: ...and is stored as a PDF with the name's extension fixed to .pdf");

  it("3: text/plain with a charset is let in", () => {
    expect(detectType(bytes("hello\nworld\n"))).toBe("text/plain; charset=utf-8");
    expect(classOf(bytes("hello\nworld\n"))).toBe("in");
  });

  it("4: markup and unknown bytes are blocked, and an owner letIn can't move them", () => {
    for (const head of [bytes("<svg onload=x>"), bytes("<!doctype html><p>"), new Uint8Array([0, 1, 2, 3, 0xff])]) {
      expect(classOf(head)).toBe("blocked");
      expect(classOf(head, ["application/octet-stream", "image/svg+xml", "text/html"])).toBe("blocked");
    }
  });

  it("5: a zip is held until the binding's letIn names it", () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);
    expect(classOf(zip)).toBe("held");
    expect(classOf(zip, ["application/zip"])).toBe("in");
  });
  it.todo("5: a held zip the owner lets in is stored, audited channel.file_release, and its row is still tainted");

  it.todo("6: channel.file_get hands out a saveRef that is one-use, lives 2 min and fills only its own binding");
  it.todo("7: plugin A's channel.file_get call can't fill binding B's slot");
  it.todo("8: a guest image inlined into a member's turn taints the turn");
  it.todo("9: no route or tool reaches a quarantine path");
  it.todo("10: a redelivered message with the same file key downloads once");
});
