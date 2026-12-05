import type { ContainerRuntime, CredentialStore } from "../ports.js";
export interface Settings {
    readonly version: 1;
    readonly port: number;
    /** "docker": real agents in containers on the Claude provider. "fake": the scripted provider, no Docker, no token (CI, trial runs). */
    readonly mode: "docker" | "fake";
    readonly image: string;
    readonly model: string;
    /**
     * D48: this install's Docker namespace (container names, the workspace label, the browser network, stopAll's scope). A hash
     * of the data folder, kept here once made, so two installs on one machine never touch each other's containers.
     */
    readonly dockerNamespace?: string;
    /** P1: the Codex agent image, once setup has built it. Only then does the server offer OpenAI (ORCIE_CODEX_IMAGE). */
    readonly codexImage?: string;
}
export interface Deps {
    /** The checkout this stack runs from; the server always starts from here, whatever the shell's folder is. */
    readonly root: string;
    /** An installed release package: already built, so setup builds only the agent image. */
    readonly prebuilt?: boolean;
    readonly dataDir: string;
    readonly workspaceId: string;
    readonly log: (line: string) => void;
    readonly ask: (question: string, fallback: string) => Promise<string>;
    readonly confirm: (question: string, fallback: boolean) => Promise<boolean>;
    /** A person is at a terminal (stdin and stdout are TTYs). `uninstall` refuses to run without one. */
    readonly interactive?: boolean;
    /** The user's home folder (tests give a fake one); uninstall never deletes it, an ancestor of it, or `/`. */
    readonly home?: string;
    readonly run: (cmd: string, args: readonly string[], opts?: {
        cwd?: string;
        inherit?: boolean;
    }) => Promise<{
        code: number;
        stdout: string;
        stderr: string;
    }>;
    readonly portFree: (port: number) => Promise<boolean>;
    readonly get: (url: string, headers?: Record<string, string>) => Promise<{
        status: number;
        body: unknown;
    } | undefined>;
    readonly post: (url: string, headers?: Record<string, string>) => Promise<{
        status: number;
        body: unknown;
    } | undefined>;
    readonly spawnServer: (env: Record<string, string>) => number;
    readonly alive: (pid: number) => boolean;
    readonly signal: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
    readonly sleep: (ms: number) => Promise<void>;
    readonly nodeVersion: string;
    readonly credentials: CredentialStore;
    readonly runtime: ContainerRuntime;
    /** `paste`: skip the Claude tool and ask for the token directly. */
    readonly signInClaude: (paste?: boolean) => Promise<void>;
    /** Which Orcie this is: "<version>+<commit>" for a release (RELEASE), "dev+<commit>" for a clone. Images are labelled with it. */
    readonly buildId?: string;
    /** P1: asks for an OpenAI API key (hidden), checks it with OpenAI and stores it. API keys only (request #7). */
    /** D49: the ChatGPT sign-in by device code; `browser` (the CLI's --browser) uses the callback flow on this machine instead. */
    readonly signInOpenAI?: (browser?: boolean) => Promise<void>;
}
export declare const DEFAULT_PORT = 8088;
export declare const DEFAULT_IMAGE = "orcie-agent:1";
/** The browser sidecar's image (agent-browser B2), built next to the agent's; used only for agents with their browser on. */
export declare const BROWSER_IMAGE = "orcie-browser:1";
export declare const CODEX_IMAGE = "orcie-agent-codex:1";
/**
 * D48: images are tagged by build, not by install (`orcie-agent:<tag>`), so installs on one build share them and installs on
 * different builds never relabel each other's. The tag is the build id with `+` as `-` (a Docker tag can't hold `+`); the
 * full id stays in the D47 label. Without a build id, the old `:1` tags.
 */
export declare function imageTag(buildId: string | undefined): string;
export interface Images {
    readonly agent: string;
    readonly browser: string;
    readonly codex: string;
}
export declare const imagesFor: (buildId: string | undefined) => Images;
/** D48: a short id for this install's Docker objects, from its data folder's real path. */
export declare function namespaceFor(dataDir: string): string;
/** The label every image setup builds carries: the build it came from. `up` and the server refuse an image from another build. */
export { IMAGE_BUILD_LABEL } from "../domain/agent-containers.js";
/** The build label of a local image, or undefined (no such image, no label, Docker unreachable). */
export declare function imageBuild(d: Deps, image: string): Promise<string | undefined>;
export declare const logFile: (d: Deps) => string;
export declare function readSettings(d: Deps): Settings | undefined;
export declare const validPort: (n: number) => boolean;
export interface Check {
    readonly name: string;
    readonly ok: boolean;
    readonly detail: string;
    readonly fix: string;
    readonly required: boolean;
}
export declare function checkPrerequisites(d: Deps, mode: "docker" | "fake"): Promise<Check[]>;
export interface Status {
    readonly setUp: boolean;
    readonly running: boolean;
    readonly pid?: number;
    readonly port?: number;
    readonly url?: string;
    readonly mode?: "docker" | "fake";
    readonly version?: string;
    readonly build?: string;
    readonly providers: string[];
}
export declare function status(d: Deps): Promise<Status>;
export declare function printStatus(d: Deps): Promise<number>;
/** Starts the server in the background from this checkout and waits until it answers. Idempotent. */
export declare function up(d: Deps): Promise<number>;
/**
 * Stops the server (letting it finish: SIGTERM, then SIGKILL after the grace period) and this workspace's agent containers.
 * Says which data folder and port it acted on, and exits 1 when nothing was running there (D34), so a `down`
 * aimed at the wrong folder never looks like success.
 */
export declare function down(d: Deps, graceMs?: number): Promise<number>;
/** Idempotent and safe to re-run: checks prerequisites, signs in, asks for the port, builds, starts, prints the address. */
export declare function setup(d: Deps, flags?: {
    fake?: boolean;
    yes?: boolean;
    port?: number;
}): Promise<number>;
/** A fresh one-time sign-in link from the running server (the service token never leaves this machine). */
export declare function signInLink(d: Deps): Promise<string | undefined>;
/**
 * D48: `images prune` removes Orcie image tags of other builds (orcie-agent, orcie-agent-codex, orcie-browser), and keeps this
 * build's. It never forces: Docker refuses to remove an image a container (of any install) still uses, and that is reported.
 * Only the owner runs it; nothing else in Orcie removes images.
 */
export declare function imagesCommand(d: Deps, args: readonly string[]): Promise<number>;
/**
 * Why a data folder must not be deleted, or undefined when it may be: never `/`, the home folder or anything above it, the
 * install folder or anything holding it, and only a folder with an Orcie marker file. Judged on the real path (a symlink's
 * target), which is also what gets deleted.
 */
export declare function dataFolderRefusal(dataDir: string, o: {
    home: string;
    root: string;
}): string | undefined;
export declare function uninstall(d: Deps, o?: {
    keyPath?: string;
}): Promise<number>;
export declare function providerCommand(d: Deps, args: readonly string[]): Promise<number>;
