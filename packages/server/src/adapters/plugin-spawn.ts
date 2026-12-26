// #1440 slice 2: runs a plugin container with the Docker CLI (docs/design/plugin-host.md §3) [automapal-orcie-be]. `docker run -i
// --rm` with pluginDockerArgs; kill() also asks the daemon to remove the container by name, since killing the local client alone can
// leave it running. Wiring into the server comes with the install routes (slice 5).
import { execFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { pluginContainerName, pluginDockerArgs, type PluginProcess, type PluginSpawn } from "../domain/plugin-supervisor.js";

export interface DockerPluginSpawnOptions {
  /** For tests: starts `docker` with these args. */
  readonly run?: (argv: string[]) => ChildProcess;
  /** For tests: `docker rm -f <name>`. */
  readonly remove?: (name: string) => void;
}

export function dockerPluginSpawn(o: DockerPluginSpawnOptions = {}): PluginSpawn {
  const run = o.run ?? ((argv) => nodeSpawn("docker", argv, { stdio: ["pipe", "pipe", "pipe"] }));
  const remove = o.remove ?? ((name) => { execFile("docker", ["rm", "-f", name], () => { /* already gone */ }); });
  return (spec): PluginProcess => {
    const name = pluginContainerName(spec.id);
    const child = run(pluginDockerArgs(spec));
    let killed = false;
    child.stdin?.on("error", () => { /* the container went away; onExit reports it */ });
    return {
      write: (line) => { if (!killed && child.stdin?.writable) child.stdin.write(line); },
      kill: () => {
        if (killed) return;
        killed = true;
        child.kill("SIGKILL");
        remove(name);
      },
      onStdout: (cb) => { child.stdout?.on("data", cb); },
      onStderr: (cb) => { child.stderr?.on("data", cb); },
      onExit: (cb) => {
        let done = false;
        const once = (code: number | null) => { if (!done) { done = true; cb(code); } };
        child.on("exit", once);
        child.on("error", () => once(null));
      },
    };
  };
}
