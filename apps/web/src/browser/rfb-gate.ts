// The page's half of the live view's input rule (agent-browser B3), adapted from the server's RfbClientFilter
// (packages/server/src/domain/rfb-filter.ts). The server already drops key, pointer and clipboard messages (RFB client types
// 4, 5 and 6) while the agent holds control; the page drops them too, so nothing typed during a handover is sent, and it keeps
// the keys and buttons the owner still holds so it can let them go before handing back. Message types it doesn't know, and
// the extended clipboard (a negative length), pass unchanged even while the agent holds control: the server refuses them and
// ends the view, so they never reach the sidecar.

const u32 = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;

export class RfbInputGate {
  private buf = new Uint8Array(0);
  private stage: "version" | "security" | "init" | "messages" = "version";
  private readonly keysDown = new Set<number>();
  private buttons = 0;
  private x = 0;
  private y = 0;
  /** Whether input may go out now: true only while the owner holds control. */
  holding = false;

  /** Bytes the page wants to send; returns what may go out. */
  push(data: Uint8Array): Uint8Array {
    const b0 = this.buf.length ? concat([this.buf, data]) : data;
    let b = b0;
    const out: Uint8Array[] = [];
    for (;;) {
      if (this.stage === "version") { if (b.length < 12) break; out.push(b.subarray(0, 12)); this.stage = String.fromCharCode(...b.subarray(0, 12)) === "RFB 003.003\n" ? "init" : "security"; b = b.subarray(12); continue; }
      if (this.stage === "security" || this.stage === "init") { if (b.length < 1) break; out.push(b.subarray(0, 1)); b = b.subarray(1); this.stage = this.stage === "security" ? "init" : "messages"; continue; }
      if (b.length < 1) break;
      const len = messageLength(b);
      if (len === undefined) { out.push(b); b = new Uint8Array(0); break; } // unknown: the server decides
      if (b.length < len) break;
      const m = b.subarray(0, len);
      b = b.subarray(len);
      const input = m[0] === 4 || m[0] === 5 || m[0] === 6;
      if (input && !this.holding) continue;
      out.push(m);
      if (m[0] === 4) { const k = u32(m, 4); if (m[1]) this.keysDown.add(k); else this.keysDown.delete(k); }
      if (m[0] === 5) { this.buttons = m[1]!; this.x = (m[2]! << 8) + m[3]!; this.y = (m[4]! << 8) + m[5]!; }
    }
    this.buf = b.length ? b.slice() : new Uint8Array(0);
    return out.length === 1 ? out[0]! : concat(out);
  }

  /** Key-ups for every key still down and a pointer event with no buttons; empty when nothing is held. Clears what it releases. */
  releaseAll(): Uint8Array {
    if (this.stage !== "messages" || (this.keysDown.size === 0 && this.buttons === 0)) return new Uint8Array(0);
    const out: Uint8Array[] = [];
    for (const k of this.keysDown) out.push(Uint8Array.of(4, 0, 0, 0, (k >>> 24) & 255, (k >>> 16) & 255, (k >>> 8) & 255, k & 255));
    if (this.buttons !== 0) out.push(Uint8Array.of(5, 0, this.x >> 8, this.x & 255, this.y >> 8, this.y & 255));
    this.keysDown.clear(); this.buttons = 0;
    return concat(out);
  }

  /** Whether a key or button is held now. */
  get anyHeld(): boolean { return this.keysDown.size > 0 || this.buttons !== 0; }
}

function messageLength(b: Uint8Array): number | undefined {
  switch (b[0]) {
    case 0: return 20;
    case 2: return b.length < 4 ? Infinity : 4 + 4 * ((b[2]! << 8) + b[3]!);
    case 3: return 10;
    case 4: return 8;
    case 5: return 6;
    case 6: { if (b.length < 8) return Infinity; const n = u32(b, 4); return n > 0x7fffffff ? undefined : 8 + n; }
    case 150: return 10;
    default: return undefined;
  }
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
