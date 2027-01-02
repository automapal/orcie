// C1 tunnel framing (docs/design/cloud-connect.md, "C1 interface"). One TLS connection from the instance to the relay carries
// many streams. A frame is: type (1 byte), stream id (4 bytes, big-endian), payload length (4 bytes), payload.
// Stream 0 is the connection itself (challenge, hello, notices, pings). Each client request is its own odd-numbered stream,
// opened by the relay. Payloads of head frames are JSON; DATA frames carry raw bytes.

export const FRAME = {
  CHALLENGE: 1, // relay -> instance, stream 0: {challenge} (32 random bytes, base64url)
  HELLO: 2,     // instance -> relay, stream 0: {instance_id, name, signature}
  READY: 3,     // relay -> instance, stream 0: {name}
  NOTICE: 4,    // relay -> instance, stream 0: {kind, ...} (traffic warning, cap reached, replaced)
  PING: 5, PONG: 6,
  REQUEST: 10,  // relay -> instance: {method, path, headers}
  RESPONSE: 11, // instance -> relay: {status, headers}
  UPGRADE: 12,  // relay -> instance: {method, path, headers}; then DATA both ways, raw bytes (the instance's 101 included)
  DATA: 13,     // either way: body bytes
  END: 14,      // either way: no more DATA from this side
  RESET: 15,    // either way: the stream is gone (abort)
  SESSION: 16,  // instance -> relay, before RESPONSE: this request is a signed-in session's, so its body may go past the
                // relay's pre-answer limit (the instance's own listener said so, with a 100 Continue only it can send)
  OPEN_TLS: 17, // relay -> instance (D97a): {ip}; a raw TLS stream the relay never decrypts, then DATA both ways, then END or RESET
  // #2038 §5: a cloud-signed push, on its own stream, beside REQUEST and OPEN_TLS (so terminated and passthrough tunnels carry it).
  PUSH: 18,      // relay -> instance: {envelope}; then the body as DATA, then END
  PUSH_ACK: 19,  // instance -> relay: {ok: true}, or {code} to refuse; the instance holds the event, not delivered yet
  PUSH_DONE: 20, // relay -> instance: the ack came within 5 s, deliver it (else the relay sends RESET)
} as const;
export type FrameType = (typeof FRAME)[keyof typeof FRAME];

export const HEADER_BYTES = 9;
/** No single frame over 256 KB: bodies are cut into DATA frames of at most 64 KB. */
export const MAX_FRAME = 256 * 1024;
export const DATA_CHUNK = 64 * 1024;

export interface Frame { readonly type: number; readonly stream: number; readonly payload: Buffer }

export function encode(type: number, stream: number, payload: Buffer | string | object = Buffer.alloc(0)): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload));
  if (body.length > MAX_FRAME) throw new Error("frame too large");
  const h = Buffer.alloc(HEADER_BYTES);
  h.writeUInt8(type, 0); h.writeUInt32BE(stream >>> 0, 1); h.writeUInt32BE(body.length, 5);
  return Buffer.concat([h, body]);
}

/** Incremental decoder: push bytes, get whole frames. A frame over MAX_FRAME throws (the connection is then closed). */
export class Decoder {
  private buf: Buffer = Buffer.alloc(0);
  push(chunk: Buffer): Frame[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Frame[] = [];
    while (this.buf.length >= HEADER_BYTES) {
      const len = this.buf.readUInt32BE(5);
      if (len > MAX_FRAME) throw new Error("frame too large");
      if (this.buf.length < HEADER_BYTES + len) break;
      out.push({ type: this.buf.readUInt8(0), stream: this.buf.readUInt32BE(1), payload: this.buf.subarray(HEADER_BYTES, HEADER_BYTES + len) });
      this.buf = this.buf.subarray(HEADER_BYTES + len);
    }
    return out;
  }
}

/** A JSON payload as an object, or undefined. */
export function json(p: Buffer): Record<string, unknown> | undefined {
  try { const v = JSON.parse(p.toString("utf8")) as unknown; return typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined; } catch { return undefined; }
}
