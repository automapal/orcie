// One control command for the sidecar, sent as one JSON line on stdin and answered as one JSON line on stdout. The server runs
// it with `docker exec -i <sidecar> node /app/src/ctl.mjs`, so the control channel needs no port.
import { connect } from "node:net";
let input = "";
for await (const c of process.stdin) { input += c; if (input.length > 64 * 1024) process.exit(2); }
const sock = connect("/tmp/orcie-browser-ctl.sock", () => sock.write(`${input.trim().split("\n")[0]}\n`));
let out = "";
sock.on("data", (d) => { out += d; });
sock.on("end", () => { process.stdout.write(out); process.exit(0); });
sock.on("error", () => { process.stdout.write(`${JSON.stringify({ error: "the browser is not running" })}\n`); process.exit(1); });
