// #1601 box 5 [automapal-orcie-fe-2]: the e2e server's plugin runs, test login only (ORCIE_TEST_PLUGIN_HOST=1). Without Docker, a
// plugin's entry runs as a plain `node` child on the host, with the same two env values the container gets (ORCIE_PLUGIN_ID,
// ORCIE_API) plus PATH, and the package folder as its working folder. There is NO sandbox: no network cut, no caps, no read-only
// root. That is why it is a test switch for the e2e's own packages: start-up stops when it is set without ORCIE_TEST_LOGIN=1, and
// main.ts ignores it when real agents run (ORCIE_AGENT_IMAGE), where plugins run in Docker as usual.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@orcie/contract";
import type { PluginProcess, PluginProcessFactory } from "../ports.js";

export function testHostPluginProcesses(node: string = process.execPath): PluginProcessFactory {
  return (spec): PluginProcess => {
    if (spec.entry.startsWith("/") || spec.entry.split("/").includes("..")) throw new Error("plugin entry must stay inside the package");
    const child = spawn(node, [join(spec.packageDir, spec.entry)], {
      cwd: spec.packageDir, stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, ORCIE_PLUGIN_ID: spec.pluginId, ORCIE_API: PLUGIN_API_VERSION },
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {}); // a closed pipe shows up as the exit
    let exited = false;
    const exitCbs: Array<(c: number | null) => void> = [];
    const done = (c: number | null) => { if (exited) return; exited = true; for (const cb of exitCbs) cb(c); };
    child.on("exit", (code) => done(code));
    child.on("error", () => done(null));
    return {
      write: (line) => { if (!exited) child.stdin.write(line); },
      onStdout: (cb) => { child.stdout.on("data", cb); },
      onStderr: (cb) => { child.stderr.on("data", cb); },
      onExit: (cb) => { exitCbs.push(cb); },
      kill: () => { if (!exited) child.kill("SIGKILL"); },
    };
  };
}

/** The switch: undefined when unset; an error at start-up when set without test login or to anything but 1. */
export function parseTestPluginHost(v: string | undefined, testLogin: boolean): PluginProcessFactory | undefined {
  if (v === undefined) return undefined;
  if (!testLogin) throw new Error("ORCIE_TEST_PLUGIN_HOST is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  if (v !== "1") throw new Error("ORCIE_TEST_PLUGIN_HOST must be 1");
  return testHostPluginProcesses();
}
