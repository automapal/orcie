// #642 slice 3: runs one local (stdio) MCP server for one call or tool listing. Author: [automapal-orcie-be-2]
//
// The server writes one JSON line first: {command, args, env}. The env values (from the vault) come this way so they are never
// in a process's argv, the container's Config.Env or its labels. After that line, stdin and stdout are the MCP server's own;
// its stderr is dropped (it may echo a token). The server already refused paths, filesystem and git servers (stdioRefusal);
// this checks again what it can: only the allowed commands, by bare name, and a fixed base env the request can't override.
import { spawn } from "node:child_process";

export const COMMANDS = new Set(["npx", "uvx", "uv", "node", "python3", "python"]);
export const LIMITS = { args: 32, argChars: 512, envNames: 16, valueChars: 8192, line: 256 * 1024 };
export const BASE_ENV = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/tmp",
  HTTPS_PROXY: "http://orcie-egress:3128", HTTP_PROXY: "http://orcie-egress:3128",
  https_proxy: "http://orcie-egress:3128", http_proxy: "http://orcie-egress:3128",
  NODE_USE_ENV_PROXY: "1",
  npm_config_cache: "/cache/npm", UV_CACHE_DIR: "/cache/uv",
  npm_config_update_notifier: "false", npm_config_yes: "true",
};
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// Names that would change how the runtime loads code or where traffic goes.
const ENV_REFUSED = /^(LD_|DYLD_|NODE_OPTIONS$|NODE_PATH$|PYTHON(PATH|STARTUP|HOME)$|BASH_ENV$|ENV$|NO_PROXY$|no_proxy$|ALL_PROXY$|all_proxy$|npm_config_|UV_)/;

/** Why a request is refused, or undefined; and the env to run it with. */
export function check(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return { refused: "send {command, args, env}" };
  const { command, args = [], env = {} } = req;
  if (typeof command !== "string" || !COMMANDS.has(command)) return { refused: "the command is not one the connector image runs" };
  if (!Array.isArray(args) || args.length > LIMITS.args || args.some((a) => typeof a !== "string" || a.length > LIMITS.argChars || a.includes("\0"))) return { refused: "bad arguments" };
  if (!env || typeof env !== "object" || Array.isArray(env)) return { refused: "bad env" };
  const names = Object.keys(env);
  if (names.length > LIMITS.envNames) return { refused: "too many env values" };
  for (const n of names) {
    const v = env[n];
    if (!ENV_NAME.test(n) || ENV_REFUSED.test(n) || Object.hasOwn(BASE_ENV, n)) return { refused: `env name ${n.slice(0, 64)} can't be set` };
    if (typeof v !== "string" || v.length > LIMITS.valueChars || v.includes("\0")) return { refused: `env value for ${n} is not usable` };
  }
  return { command, args, env: { ...env, ...BASE_ENV } };
}

function fail(why) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: `connector sidecar: ${why}` } })}\n`);
  process.exit(2);
}

function main() {
  let buf = Buffer.alloc(0);
  const onFirst = (d) => {
    buf = Buffer.concat([buf, d]);
    const nl = buf.indexOf(10);
    if (nl < 0) { if (buf.length > LIMITS.line) fail("the first line is too long"); return; }
    process.stdin.off("data", onFirst);
    process.stdin.pause();
    let req;
    try { req = JSON.parse(buf.subarray(0, nl).toString("utf8")); } catch { fail("the first line is not JSON"); return; }
    const rest = buf.subarray(nl + 1);
    buf = Buffer.alloc(0);
    const c = check(req);
    if (c.refused) { fail(c.refused); return; }
    const child = spawn(c.command, c.args, { env: c.env, cwd: "/tmp", stdio: ["pipe", "pipe", "ignore"] });
    child.on("error", () => fail("the command could not start"));
    child.stdin.on("error", () => {});
    if (rest.length) child.stdin.write(rest);
    process.stdin.pipe(child.stdin);
    process.stdin.resume();
    child.stdout.pipe(process.stdout);
    child.on("exit", (code) => process.exit(code ?? 1));
    process.stdin.on("end", () => setTimeout(() => child.kill("SIGTERM"), 2000).unref());
    for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => { child.kill("SIGTERM"); process.exit(1); });
  };
  process.stdin.on("data", onFirst);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
