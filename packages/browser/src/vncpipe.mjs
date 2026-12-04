// stdin/stdout relay to this sidecar's VNC server (loopback only). The server runs it with `docker exec -i` for the owner's live
// view (B3), so no port is published. Ported from the legacy harness (harness/bin/orcie-vncpipe), adapted under D38.
import { createConnection } from "node:net";
const vnc = createConnection({ host: "127.0.0.1", port: 5900 }, () => { process.stdin.pipe(vnc); vnc.pipe(process.stdout); });
vnc.on("error", (e) => { process.stderr.write(`vncpipe: ${e.message}\n`); process.exit(1); });
vnc.on("end", () => process.exit(0));
process.stdin.on("end", () => vnc.end());
