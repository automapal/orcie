/** The image label naming the build an image came from (setup and `up` set it; see cli/ops.ts). */
export declare const IMAGE_BUILD_LABEL = "com.automapal.orcie.version";
import type { BrowserOff, ContainerRuntime, CredentialStore, ContainerInfo } from "../ports.js";
export interface AgentContainers {
    /** Starts the agent's container if it is not running on the current image; idempotent. Storage is kept. */
    ensure(agentId: string): Promise<ContainerInfo>;
    /** The agent's own platform token, for the provider to call its service. */
    token(agentId: string): string | undefined;
    /** Where an agent's CPU and memory come from, asked at every start so a recreated container keeps its limits (D33). */
    useLimits(limitsFor: (agentId: string) => {
        cpus: number;
        memoryMb: number;
    } | undefined): void;
    /** Whether an agent of this provider can be started here at all: Claude always, any other only with its image (P1). */
    canRun?(providerId: string): boolean;
    /** The agent's provider (fixed at the hire), asked at every start: it picks the image (P1). */
    useProvider(providerFor: (agentId: string) => string | undefined): void;
    /** Whether the agent has its browser on (agent-browser B2), asked at every start. */
    useBrowser(browserFor: (agentId: string) => boolean): void;
    /** Told at each start whether the agent's browser had to stay off (D58(d)), so the server can audit it and say so once. */
    useBrowserOff?(fn: (agentId: string, off: BrowserOff | undefined) => void): void;
    /** Stops the agent's browser only (pause): no live Chromium with logged-in sites while paused. The next turn's ensure starts it. */
    stopBrowser(agentId: string): Promise<void>;
    /** A raw RFB stream to the agent's browser (live view); undefined when it has none running. */
    browserLive(agentId: string): Promise<import("../ports.js").BrowserLiveStream | undefined>;
    /** One control command to the agent's browser sidecar; undefined when it has none. */
    browserControl(agentId: string, command: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
    /** Applies new limits to the agent's container now if it exists; a container not yet made gets them at its start (useLimits). */
    setLimits(agentId: string, limits: {
        cpus: number;
        memoryMb: number;
    }): Promise<void>;
    /** The engine's CPUs and memory, if the runtime can tell. */
    engine(): Promise<{
        cpus: number;
        memoryMb: number;
    } | undefined>;
    /** Restart: removes the container and starts a new one on the current image. Storage is kept. */
    recreate(agentId: string): Promise<ContainerInfo>;
    /** Stops the container without removing it (before packing its storage); `ensure` starts it again. */
    halt(agentId: string): Promise<void>;
    /** Lay-off: removes the container for good and drops the agent's platform token. Storage stays on disk. */
    retire(agentId: string): Promise<void>;
    /** The agent's storage folder on the host. */
    storageDir(agentId: string): string;
}
/**
 * Per-agent container lifecycle: its storage folder, its own token (issued once, spec 02.5), and the image of its provider (P1).
 * No provider credential enters any container (D46): the env is the agent's own token and the service port, nothing else.
 */
export declare function createAgentContainers(opts: {
    runtime: ContainerRuntime;
    credentials: CredentialStore;
    dataDir: string;
    /** The Claude agent image (the default provider). */
    image: string;
    /** Other providers' images by provider id (P1: openai → the Codex image). A provider with none here can't start. */
    images?: Readonly<Record<string, string>>;
    cpus?: number;
    memoryMb?: number;
    user?: string;
    /** The browser sidecar's image and seccomp profile; without them no agent gets a browser. */
    browser?: {
        image: string;
        seccompProfile: string;
    };
    /**
     * This server's build ("<version>+<commit>", from `orcie up`). When set, an image whose build label differs is refused:
     * an upgrade without setup must not run agents on images that lack the fixes since (lead on 0.0.37).
     */
    build?: string;
}): AgentContainers;
