// The browser MCP server as the CLI sees it (agent-browser B2): a stdio command that relays to the browser sidecar's socket.
// The sidecar runs Chromium and the MCP server; this container holds neither, only the socket on the shared volume.
import { connect } from "node:net";

export const BROWSER_SOCKET = "/browser-sock/mcp.sock";

const sock = connect(process.argv[2] ?? BROWSER_SOCKET, () => { process.stdin.pipe(sock); sock.pipe(process.stdout); });
sock.on("error", () => {
  // An MCP error the CLI can show: the browser is not running (yet).
  process.stderr.write("the browser is not running; the owner can restart the agent\n");
  process.exit(1);
});
sock.on("end", () => process.exit(0));
process.stdin.on("end", () => sock.end());
