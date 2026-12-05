// B3b photo-page check (ci:docker): run inside the browser sidecar with `docker exec -i <sidecar> node - < paint-photo.mjs`.
// Over the sidecar's own MCP socket (the agent's path, with its tool allowlist), it fills the page with a photo-like picture
// (smooth gradients plus grain, redrawn every 400 ms): the content x11vnc would send as JPEG if it were allowed to. The sidecar
// runs with --network none, so the picture is drawn by the page itself instead of loaded from a site.
import { connect } from "node:net";

const PAINT = `() => {
  document.body.style.margin = "0";
  const c = document.createElement("canvas");
  c.width = innerWidth; c.height = innerHeight;
  document.body.appendChild(c);
  const g = c.getContext("2d");
  let t = 0;
  const draw = () => {
    t++;
    for (let i = 0; i < 6; i++) {
      const x = (Math.sin(t / 7 + i) * 0.5 + 0.5) * c.width, y = (Math.cos(t / 5 + i * 2) * 0.5 + 0.5) * c.height;
      const r = g.createRadialGradient(x, y, 10, x, y, 400 + 80 * i);
      r.addColorStop(0, "hsl(" + ((t * 13 + i * 60) % 360) + ",80%,60%)");
      r.addColorStop(1, "hsla(" + ((t * 7 + i * 90) % 360) + ",70%,30%,0)");
      g.fillStyle = r; g.fillRect(0, 0, c.width, c.height);
    }
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
    for (let p = 0; p < d.length; p += 4) { const n = (Math.random() - 0.5) * 40; d[p] += n; d[p + 1] += n; d[p + 2] += n; }
    g.putImageData(img, 0, 0);
  };
  draw();
  setInterval(draw, 400);
  return "painted " + c.width + "x" + c.height;
}`;

const sock = connect("/sock/mcp.sock");
let buf = "", id = 0;
const waiting = new Map();
sock.on("data", (d) => {
  buf += d;
  let nl; while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    let j; try { j = JSON.parse(line); } catch { continue; }
    if (j.id !== undefined && waiting.has(j.id)) { waiting.get(j.id)(j); waiting.delete(j.id); }
  }
});
const call = (method, params) => new Promise((resolve) => { const n = ++id; waiting.set(n, resolve); sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`); });
const fail = (m) => { process.stderr.write(`paint-photo: ${m}\n`); process.exit(1); };
sock.on("error", (e) => fail(e.message));
setTimeout(() => fail("timed out"), 60_000).unref();

const init = await call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "orcie-ci", version: "1" } });
if (init.error) fail(`initialize: ${JSON.stringify(init.error)}`);
sock.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
const r = await call("tools/call", { name: "browser_evaluate", arguments: { function: PAINT } });
const text = JSON.stringify(r.result ?? r.error ?? {});
if (r.error || r.result?.isError || !/painted \d+x\d+/.test(text)) fail(`browser_evaluate: ${text.slice(0, 400)}`);
console.log(/painted \d+x\d+/.exec(text)[0]);
// The MCP session ends with this socket; the page and its timer stay in Chromium.
sock.end();
process.exit(0);
