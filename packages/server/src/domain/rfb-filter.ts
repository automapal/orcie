// The owner's live view of an agent's browser (agent-browser B3): the page's half of the RFB (VNC) stream, checked on the
// server before it reaches the sidecar. The handshake must be RFB 3.8 (or 3.3) with security type None; after it, every
// client message is parsed by its known length. Key, pointer and clipboard messages (types 4, 5, 6) pass only while the owner
// holds control; otherwise they are dropped, so the page's own state is never trusted. Any message type not listed here, a
// malformed handshake or an oversized clipboard ends the connection (RFC 6143 section 7).

export class RfbRefused extends Error {}

const CUT_MAX = 256 * 1024;

/**
 * Encodings the page may not ask for. This is the only guard against JPEG: x11vnc has no switch for it (the `-nojpeg` flag
 * from #64 is not an x11vnc option and kept it from starting). Checked against noVNC 1.7's own list (`_sendEncodings`).
 *
 * Frames the page would have to draw from a data: URL, which our CSP (img-src 'self') blocks (QA on #64 at 25287b2): noVNC
 * draws these through img.src = "data:..." (display.js imageRect). Without a JPEG quality level, Tight sends no JPEG
 * (RFC 6143 7.7.6; libvncserver's tight encoder), so Tight itself stays.
 * - TightPNG (-260) and the JPEG encoding (21);
 * - JPEG quality level 0-9 (-32..-23), fine-grained quality (-512..-412) and chroma subsampling (-768..-763).
 *
 * Pseudo-encodings that, once the server acks them, make noVNC send messages this filter does not take (QA on #70):
 * - QEMU extended key event (-258): type-255 keys, which would also get past the key tracking for releaseAll();
 * - extended clipboard (0xC0A1E5CE): a negative-length ClientCutText;
 * - extended mouse buttons (-316): a 7-byte PointerEvent with bit 7 set, which would put the message framing out of step;
 * - fence (-312): ClientFence replies (type 248).
 * Without them noVNC keeps to plain keys, pointer events and cut text.
 */
const EXTENDED_CLIPBOARD = 0xc0a1e5ce | 0;
export function refusedEncoding(e: number): boolean {
  return e === -260 || e === 21 || (e >= -32 && e <= -23) || (e >= -512 && e <= -412) || (e >= -768 && e <= -763)
    || e === -258 || e === EXTENDED_CLIPBOARD || e === -316 || e === -312;
}

/** SetEncodings without the refused encodings; the same buffer when there is nothing to drop. */
function filterEncodings(msg: Buffer): Buffer {
  const n = msg.readUInt16BE(2);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) { const e = msg.readInt32BE(4 + 4 * i); if (!refusedEncoding(e)) keep.push(e); }
  if (keep.length === n) return msg;
  const out = Buffer.alloc(4 + 4 * keep.length);
  out[0] = 2; out.writeUInt16BE(keep.length, 2);
  keep.forEach((e, i) => out.writeInt32BE(e, 4 + 4 * i));
  return out;
}

export class RfbClientFilter {
  private buf: Buffer = Buffer.alloc(0);
  private stage: "version" | "security" | "init" | "messages" = "version";
  private v33 = false;
  /** Keys and buttons the owner left pressed, from the messages let through: released when control goes back (QA on ba5f01c). */
  private readonly keysDown = new Set<number>();
  private buttons = 0;
  private x = 0;
  private y = 0;
  /** Called for each input message; true lets it through. */
  constructor(private readonly inputAllowed: () => boolean) {}

  /** Feeds bytes from the page; returns the bytes to forward to the sidecar. Throws RfbRefused to end the connection. */
  push(data: Buffer): Buffer {
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    const out: Buffer[] = [];
    for (;;) {
      const b = this.buf;
      if (this.stage === "version") {
        if (b.length < 12) break;
        const v = b.subarray(0, 12).toString("latin1");
        if (v !== "RFB 003.008\n" && v !== "RFB 003.003\n") throw new RfbRefused("RFB version");
        this.v33 = v === "RFB 003.003\n";
        out.push(b.subarray(0, 12)); this.buf = b.subarray(12);
        this.stage = this.v33 ? "init" : "security";
        continue;
      }
      if (this.stage === "security") {
        if (b.length < 1) break;
        if (b[0] !== 1) throw new RfbRefused("security type must be None"); // the server is the access control, not VNC
        out.push(b.subarray(0, 1)); this.buf = b.subarray(1); this.stage = "init";
        continue;
      }
      if (this.stage === "init") {
        if (b.length < 1) break;
        out.push(b.subarray(0, 1)); this.buf = b.subarray(1); this.stage = "messages";
        continue;
      }
      if (b.length < 1) break;
      const len = this.messageLength(b);
      if (len === undefined || b.length < len) break;
      const raw = b.subarray(0, len);
      const msg = raw[0] === 2 ? filterEncodings(raw) : raw;
      this.buf = b.subarray(len);
      const input = msg[0] === 4 || msg[0] === 5 || msg[0] === 6;
      if (!input || this.inputAllowed()) {
        out.push(msg);
        if (msg[0] === 4) { const k = msg.readUInt32BE(4); if (msg[1]) this.keysDown.add(k); else this.keysDown.delete(k); }
        if (msg[0] === 5) { this.buttons = msg[1]!; this.x = msg.readUInt16BE(2); this.y = msg.readUInt16BE(4); }
      }
    }
    if (this.buf.length > CUT_MAX + 64) throw new RfbRefused("message too long");
    return out.length === 1 ? out[0]! : Buffer.concat(out);
  }

  /**
   * Key-ups for every key still down and a pointer event with no buttons, for the sidecar when control goes back to the agent or
   * the view closes, so the agent never inherits a held key such as Ctrl. Empty when nothing is held or before the handshake.
   */
  releaseAll(): Buffer {
    if (this.stage !== "messages" || (this.keysDown.size === 0 && this.buttons === 0)) return Buffer.alloc(0);
    const out: Buffer[] = [];
    for (const k of this.keysDown) { const m = Buffer.alloc(8); m[0] = 4; m[1] = 0; m.writeUInt32BE(k, 4); out.push(m); }
    if (this.buttons !== 0) { const m = Buffer.alloc(6); m[0] = 5; m[1] = 0; m.writeUInt16BE(this.x, 2); m.writeUInt16BE(this.y, 4); out.push(m); }
    this.keysDown.clear(); this.buttons = 0;
    return Buffer.concat(out);
  }

  /** The whole length of the message at the start of `b`, undefined until enough bytes are there to know it. */
  private messageLength(b: Buffer): number | undefined {
    switch (b[0]) {
      case 0: return 20; // SetPixelFormat
      case 2: { // SetEncodings
        if (b.length < 4) return undefined;
        const n = b.readUInt16BE(2);
        if (n > 64) throw new RfbRefused("too many encodings");
        return 4 + 4 * n;
      }
      case 3: return 10; // FramebufferUpdateRequest
      case 4: return 8; // KeyEvent
      case 5: { // PointerEvent; bit 7 of the mask marks the extended (7-byte) form, which is never asked for (-316 is refused)
        if (b.length < 2) return undefined;
        if (b[1]! & 0x80) throw new RfbRefused("extended pointer event");
        return 6;
      }
      case 6: { // ClientCutText
        if (b.length < 8) return undefined;
        const n = b.readInt32BE(4);
        if (n < 0 || n > CUT_MAX) throw new RfbRefused("clipboard"); // negative is the extended clipboard: not supported
        return 8 + n;
      }
      case 150: return 10; // EnableContinuousUpdates
      default: throw new RfbRefused(`message type ${b[0]}`);
    }
  }
}
