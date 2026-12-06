// One control command for the sidecar, sent as one JSON line on stdin and answered as one JSON line on stdout. The server runs
// it with `docker exec -i <sidecar> node /app/src/ctl.mjs`, so the control channel needs no port.
import { connect } from "node:net";
let input = "";
for await (const c of process.stdin) { input += c; if (input.length > 64 * 1024) process.exit(2); }
// `ctl.mjs egress`: the egress proxy's control socket (D69 hold), in the egress container.
const path = process.argv[2] === "egress" ? "/tmp/orcie-egress-ctl.sock" : "/tmp/orcie-browser-ctl.sock";
const sock = connect(path, () => sock.write(`${input.trim().split("\n")[0]}\n`));
let out = "";
sock.on("data", (d) => { out += d; });
// No process.exit() after writing: on a pipe (docker exec) stdout is asynchronous, and exiting cut every answer at 64 KB, so
// a screenshot never arrived whole. The process ends by itself once the socket is closed and stdout has drained.
sock.on("end", () => { process.stdout.write(out); });
sock.on("error", () => { process.exitCode = 1; process.stdout.write(`${JSON.stringify({ error: "the browser is not running" })}\n`); });
