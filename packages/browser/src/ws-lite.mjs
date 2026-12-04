// A minimal WebSocket server side (RFC 6455) for the CDP proxy: text and binary frames, fragments, ping, close.
// Ported from the legacy harness (harness/src/ws-lite.ts), adapted under D38.
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 64 * 1024 * 1024;

export class WsConn {
  constructor(sock, head) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.frag = []; this.fragText = false; this.closed = false;
    this.onMessage = () => {}; this.onClose = () => {};
    sock.on("data", (d) => this.feed(d)); sock.on("close", () => this.end()); sock.on("error", () => this.end());
    if (head?.length) this.feed(head);
  }
  end() { if (this.closed) return; this.closed = true; this.onClose(); }
  feed(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > MAX_FRAME) return void this.close();
      const start = off + (masked ? 4 : 0);
      if (b.length < start + len) return;
      let payload = b.subarray(start, start + len);
      if (masked) { const k = b.subarray(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= k[i & 3]; }
      this.buf = b.subarray(start + len);
      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { this.frame(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2) { this.frag = [payload]; this.fragText = op === 0x1; } else if (op === 0x0) this.frag.push(payload);
      if (fin) { const data = Buffer.concat(this.frag); this.frag = []; this.onMessage({ data, text: this.fragText }); }
    }
  }
  frame(op, payload) {
    if (this.closed) return;
    const n = payload.length;
    let head;
    if (n < 126) head = Buffer.from([0x80 | op, n]);
    else if (n < 65536) head = Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    this.sock.write(Buffer.concat([head, payload]));
  }
  send(data) { typeof data === "string" ? this.frame(0x1, Buffer.from(data)) : this.frame(0x2, data); }
  close() { if (this.closed) return; try { this.frame(0x8, Buffer.alloc(0)); this.sock.end(); } catch { /* gone */ } this.end(); }
}

export function upgrade(req, sock, head) {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || String(req.headers.upgrade).toLowerCase() !== "websocket") { sock.end("HTTP/1.1 400 Bad Request\r\n\r\n"); return null; }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WsConn(sock, head);
}
