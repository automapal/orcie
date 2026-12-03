import { resolve } from "node:path";
import { startServer } from "./adapters/http/server.js";

const env = process.env;
const server = await startServer({
  port: Number(env["ORCIE_PORT"] ?? 8088),
  host: env["ORCIE_HOST"] ?? "127.0.0.1",
  workspaceId: env["ORCIE_WORKSPACE"] ?? "default",
  dataDir: resolve(env["ORCIE_DATA_DIR"] ?? ".data/local"),
  ...(env["ORCIE_WEB_DIR"] ? { webDir: resolve(env["ORCIE_WEB_DIR"]) } : {}),
  testLogin: env["ORCIE_TEST_LOGIN"] === "1",
  publicMode: env["ORCIE_PUBLIC_MODE"] === "1",
});
console.log(`orcie listening on ${server.url}`);
const stop = () => void server.stop().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
