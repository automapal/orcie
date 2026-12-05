// A minimal WebSocket server side (RFC 6455) for the browser live view (agent-browser B3): binary frames, fragments, ping and
// close. Ported from packages/browser/src/ws-lite.mjs (itself ported from the legacy harness). Client frames must be masked.
import { createHash } from "node:crypto";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 1024 * 1024;
export class WsConn {
    sock;
    buf = Buffer.alloc(0);
    frag = [];
    closed = false;
    onMessage = () => { };
    onClose = () => { };
    constructor(sock, head) {
        this.sock = sock;
        sock.on("data", (d) => this.feed(d));
        sock.on("close", () => this.end());
        sock.on("error", () => this.end());
        if (head?.length)
            this.feed(head);
    }
    end() { if (this.closed)
        return; this.closed = true; this.sock.destroy(); this.onClose(); }
    feed(d) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
        for (;;) {
            const b = this.buf;
            if (b.length < 2)
                return;
            const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
            if (!masked)
                return this.close(1002);
            let len = b[1] & 0x7f, off = 2;
            if (len === 126) {
                if (b.length < 4)
                    return;
                len = b.readUInt16BE(2);
                off = 4;
            }
            else if (len === 127) {
                if (b.length < 10)
                    return;
                const big = b.readBigUInt64BE(2);
                if (big > BigInt(MAX_FRAME))
                    return this.close(1009);
                len = Number(big);
                off = 10;
            }
            if (len > MAX_FRAME)
                return this.close(1009);
            const start = off + 4;
            if (b.length < start + len)
                return;
            const k = b.subarray(off, start);
            const payload = Buffer.from(b.subarray(start, start + len));
            for (let i = 0; i < payload.length; i++)
                payload[i] ^= k[i & 3];
            this.buf = b.subarray(start + len);
            if (op === 0x8)
                return this.close(1000);
            if (op === 0x9) {
                this.frame(0xa, payload);
                continue;
            }
            if (op === 0xa)
                continue;
            if (op === 0x1)
                return this.close(1003); // binary only
            if (op === 0x2)
                this.frag = [payload];
            else if (op === 0x0)
                this.frag.push(payload);
            else
                return this.close(1002);
            if (this.frag.reduce((n, p) => n + p.length, 0) > MAX_FRAME)
                return this.close(1009);
            if (fin) {
                const data = Buffer.concat(this.frag);
                this.frag = [];
                this.onMessage(data);
            }
            if (this.closed)
                return;
        }
    }
    frame(op, payload) {
        if (this.closed)
            return;
        const n = payload.length;
        let head;
        if (n < 126)
            head = Buffer.from([0x80 | op, n]);
        else if (n < 65536)
            head = Buffer.from([0x80 | op, 126, n >> 8, n & 255]);
        else {
            head = Buffer.alloc(10);
            head[0] = 0x80 | op;
            head[1] = 127;
            head.writeBigUInt64BE(BigInt(n), 2);
        }
        this.sock.write(Buffer.concat([head, payload]));
    }
    send(data) { this.frame(0x2, data); }
    close(code = 1000) {
        if (this.closed)
            return;
        try {
            const p = Buffer.alloc(2);
            p.writeUInt16BE(code);
            this.frame(0x8, p);
            this.sock.end();
        }
        catch { /* gone */ }
        this.closed = true;
        this.onClose();
    }
}
/** Answers the upgrade (101) with the given subprotocol, or refuses it with a status. */
export function acceptUpgrade(headers, sock, head, protocol) {
    const key = headers["sec-websocket-key"];
    const offered = String(headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
    if (typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key) || String(headers["upgrade"]).toLowerCase() !== "websocket" || headers["sec-websocket-version"] !== "13") {
        refuseUpgrade(sock, 400);
        return undefined;
    }
    if (!offered.includes(protocol)) {
        refuseUpgrade(sock, 400);
        return undefined;
    }
    const accept = createHash("sha1").update(key + GUID).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`);
    return new WsConn(sock, head);
}
export function refuseUpgrade(sock, status) {
    const text = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 421: "Misdirected Request", 503: "Service Unavailable" };
    try {
        sock.end(`HTTP/1.1 ${status} ${text[status] ?? "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
    catch { /* gone */ }
    sock.destroy();
}
