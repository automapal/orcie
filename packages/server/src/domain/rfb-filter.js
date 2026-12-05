// The owner's live view of an agent's browser (agent-browser B3): the page's half of the RFB (VNC) stream, checked on the
// server before it reaches the sidecar. The handshake must be RFB 3.8 (or 3.3) with security type None; after it, every
// client message is parsed by its known length. Key, pointer and clipboard messages (types 4, 5, 6) pass only while the owner
// holds control; otherwise they are dropped, so the page's own state is never trusted. Any message type not listed here, a
// malformed handshake or an oversized clipboard ends the connection (RFC 6143 section 7).
import { RFB_ALLOWED_ENCODINGS, RFB_CLIENT_TYPES, RFB_FALLBACK_ENCODING } from "@orcie/contract";
export class RfbRefused extends Error {
}
const CUT_MAX = 256 * 1024;
/**
 * SetEncodings with only the encodings on RFB_ALLOWED_ENCODINGS (contract browser.ts: the one list the page's gate uses too),
 * in the page's order; Raw if nothing allowed is left. An allow-list, not a deny-list (lead's ruling on #71): a number noVNC or
 * libvncserver adds later is dropped until someone checks it. The same buffer when nothing is dropped.
 */
function filterEncodings(msg) {
    const n = msg.readUInt16BE(2);
    const keep = [];
    for (let i = 0; i < n; i++) {
        const e = msg.readInt32BE(4 + 4 * i);
        if (ALLOWED.has(e))
            keep.push(e);
    }
    if (keep.length === n)
        return msg;
    if (keep.length === 0)
        keep.push(RFB_FALLBACK_ENCODING);
    const out = Buffer.alloc(4 + 4 * keep.length);
    out[0] = 2;
    out.writeUInt16BE(keep.length, 2);
    keep.forEach((e, i) => out.writeInt32BE(e, 4 + 4 * i));
    return out;
}
const ALLOWED = new Set(RFB_ALLOWED_ENCODINGS);
const CLIENT_TYPES = new Set(RFB_CLIENT_TYPES);
export class RfbClientFilter {
    inputAllowed;
    buf = Buffer.alloc(0);
    stage = "version";
    v33 = false;
    /** Keys and buttons the owner left pressed, from the messages let through: released when control goes back (QA on ba5f01c). */
    keysDown = new Set();
    buttons = 0;
    x = 0;
    y = 0;
    /** Called for each input message; true lets it through. */
    constructor(inputAllowed) {
        this.inputAllowed = inputAllowed;
    }
    /** Feeds bytes from the page; returns the bytes to forward to the sidecar. Throws RfbRefused to end the connection. */
    push(data) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
        const out = [];
        for (;;) {
            const b = this.buf;
            if (this.stage === "version") {
                if (b.length < 12)
                    break;
                const v = b.subarray(0, 12).toString("latin1");
                if (v !== "RFB 003.008\n" && v !== "RFB 003.003\n")
                    throw new RfbRefused("RFB version");
                this.v33 = v === "RFB 003.003\n";
                out.push(b.subarray(0, 12));
                this.buf = b.subarray(12);
                this.stage = this.v33 ? "init" : "security";
                continue;
            }
            if (this.stage === "security") {
                if (b.length < 1)
                    break;
                if (b[0] !== 1)
                    throw new RfbRefused("security type must be None"); // the server is the access control, not VNC
                out.push(b.subarray(0, 1));
                this.buf = b.subarray(1);
                this.stage = "init";
                continue;
            }
            if (this.stage === "init") {
                if (b.length < 1)
                    break;
                out.push(b.subarray(0, 1));
                this.buf = b.subarray(1);
                this.stage = "messages";
                continue;
            }
            if (b.length < 1)
                break;
            const len = this.messageLength(b);
            if (len === undefined || b.length < len)
                break;
            const raw = b.subarray(0, len);
            const msg = raw[0] === 2 ? filterEncodings(raw) : raw;
            this.buf = b.subarray(len);
            const input = msg[0] === 4 || msg[0] === 5 || msg[0] === 6;
            if (!input || this.inputAllowed()) {
                out.push(msg);
                if (msg[0] === 4) {
                    const k = msg.readUInt32BE(4);
                    if (msg[1])
                        this.keysDown.add(k);
                    else
                        this.keysDown.delete(k);
                }
                if (msg[0] === 5) {
                    this.buttons = msg[1];
                    this.x = msg.readUInt16BE(2);
                    this.y = msg.readUInt16BE(4);
                }
            }
        }
        if (this.buf.length > CUT_MAX + 64)
            throw new RfbRefused("message too long");
        return out.length === 1 ? out[0] : Buffer.concat(out);
    }
    /**
     * Key-ups for every key still down and a pointer event with no buttons, for the sidecar when control goes back to the agent or
     * the view closes, so the agent never inherits a held key such as Ctrl. Empty when nothing is held or before the handshake.
     */
    releaseAll() {
        if (this.stage !== "messages" || (this.keysDown.size === 0 && this.buttons === 0))
            return Buffer.alloc(0);
        const out = [];
        for (const k of this.keysDown) {
            const m = Buffer.alloc(8);
            m[0] = 4;
            m[1] = 0;
            m.writeUInt32BE(k, 4);
            out.push(m);
        }
        if (this.buttons !== 0) {
            const m = Buffer.alloc(6);
            m[0] = 5;
            m[1] = 0;
            m.writeUInt16BE(this.x, 2);
            m.writeUInt16BE(this.y, 4);
            out.push(m);
        }
        this.keysDown.clear();
        this.buttons = 0;
        return Buffer.concat(out);
    }
    /** The whole length of the message at the start of `b`, undefined until enough bytes are there to know it. */
    messageLength(b) {
        if (!CLIENT_TYPES.has(b[0]))
            throw new RfbRefused(`message type ${b[0]}`); // no length to skip it by: end the view
        switch (b[0]) {
            case 0: return 20; // SetPixelFormat
            case 2: { // SetEncodings
                if (b.length < 4)
                    return undefined;
                const n = b.readUInt16BE(2);
                if (n > 64)
                    throw new RfbRefused("too many encodings");
                return 4 + 4 * n;
            }
            case 3: return 10; // FramebufferUpdateRequest
            case 4: return 8; // KeyEvent
            case 5: { // PointerEvent; bit 7 of the mask marks the 7-byte extended form, never asked for (-316 is not allowed)
                if (b.length < 2)
                    return undefined;
                if (b[1] & 0x80)
                    throw new RfbRefused("extended pointer event");
                return 6;
            }
            case 6: { // ClientCutText
                if (b.length < 8)
                    return undefined;
                const n = b.readInt32BE(4);
                if (n < 0 || n > CUT_MAX)
                    throw new RfbRefused("clipboard"); // negative is the extended clipboard: not supported
                return 8 + n;
            }
            case 150: return 10; // EnableContinuousUpdates
            default: throw new RfbRefused(`message type ${b[0]}`);
        }
    }
}
