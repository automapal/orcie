import type { Server } from "node:http";

/** Node closes an idle kept-alive connection after 5 s. A client that sends its next request on that connection at the same
 * moment gets a reset (ECONNRESET), seen in CI as pause-ui's Resume POST failing. Browsers and our clients keep connections
 * for longer, so the server keeps them for 65 s; the header timeout must stay above it, or Node cuts a slow request first. */
export const KEEP_ALIVE_MS = 65_000;
export function keepAlive(server: Server): void {
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = KEEP_ALIVE_MS + 1_000;
}
