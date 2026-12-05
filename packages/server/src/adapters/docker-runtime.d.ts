import type { ContainerRuntime } from "../ports.js";
export declare const LOG_LIMIT: readonly ["--log-driver", "json-file", "--log-opt", "max-size=10m", "--log-opt", "max-file=3"];
/** Starts a long-running docker command with stdin and stdout as streams (the live view); injectable for tests. */
export type Spawn = (argv: readonly string[]) => {
    stdin: NodeJS.WritableStream;
    stdout: NodeJS.ReadableStream;
    kill(): void;
    on(ev: "exit", fn: () => void): void;
};
export type Exec = (argv: readonly string[], input?: string, timeoutMs?: number) => Promise<{
    code: number;
    stdout: string;
    stderr: string;
}>;
/** Runs the Docker-compatible CLI without a shell: arguments are an array, never a string. `input` goes to its stdin. */
export declare const cliExec: (bin?: string) => Exec;
/**
 * D34: a container is ours only if it carries this label with our workspace id. Names can collide with
 * other software on the same machine (another product's `orcie-*` containers), so no call ever selects a
 * container by name prefix, and every call on a single container checks the label first.
 */
export declare const WORKSPACE_LABEL = "com.automapal.orcie.workspace";
export declare const containerName: (workspaceId: string, agentId: string) => string;
/** Set on an agent container that has its browser socket mounted, so turning the browser on or off recreates it. */
export declare const BROWSER_LABEL = "com.automapal.orcie.browser";
/**
 * What the container was made from (lead, after D46): HMAC-SHA256 over the image id and the sorted name=value pairs of its
 * environment, keyed with a secret the server keeps in its data folder and never gives to a container. A container with no
 * label or another value is recreated, so a removed secret or a rotated value never lingers in a running container's env.
 */
export declare const ENV_LABEL = "com.automapal.orcie.env-hmac";
/**
 * The ENV_LABEL key: 32 random bytes in `<dataDir>/env-label.key` (mode 0600), made on first use and kept across restarts,
 * so a restart doesn't recreate every container. A file that isn't 32 bytes is replaced (containers are recreated once).
 */
export declare function loadEnvLabelKey(dataDir: string): Buffer;
export declare function envLabel(key: Buffer, imageId: string, env: Readonly<Record<string, string>>): string;
/** D58: the AppArmor profile the browser sidecar runs under (`packages/browser/apparmor/orcie-browser`, loaded once by the owner). */
export declare const BROWSER_APPARMOR = "orcie-browser";
/**
 * D58(d): what `/proc/1/attr/current` in the sidecar must read, exactly. A Docker engine can drop `--security-opt apparmor=`
 * silently (docker-in-docker starts it `unconfined`), so Docker accepting the flag proves nothing; anything else is `wrong_profile`.
 */
export declare const BROWSER_APPARMOR_CURRENT = "orcie-browser (enforce)";
/**
 * How a sidecar that had to go went: removed; not removable but killed and kept from restarting; or not even that (the per-call
 * profile checks then still stand in the way). Fixed words only, nothing the sidecar wrote.
 */
export type SidecarRemoval = "removed" | "killed" | "kill_failed";
/** D58(d): the browser sidecar is not under its AppArmor profile; the sidecar is removed and the browser and its view stay off. */
/** The exit code of the sidecar's entrypoint when its own profile check fails (packages/browser/src/main.mjs). */
export declare const WRONG_PROFILE_EXIT = 78;
export declare class WrongProfileError extends Error {
    readonly removal: SidecarRemoval;
    readonly code = "wrong_profile";
    constructor(removal: SidecarRemoval);
}
/** The sidecar was not running right after its start (it exited or crashed): not a profile problem, so not wrong_profile. */
export declare class BrowserStartFailedError extends Error {
    readonly removal: SidecarRemoval;
    readonly code = "browser_start_failed";
    constructor(removal: SidecarRemoval);
}
/** `envKey`: the ENV_LABEL key, kept across restarts by main.ts; without it a random key for this runtime's lifetime (every container is recreated once). */
export declare function createDockerRuntime(opts: {
    workspaceId: string;
    exec?: Exec;
    spawn?: Spawn;
    envKey?: Buffer;
}): ContainerRuntime;
