import type { DeviceSignIns } from "../chatgpt-login.js";
import { type ScriptedReply } from "../fake-provider.js";
import { type IdentityProvider } from "../google-idp.js";
import { type HostResources } from "../../domain/resources.js";
import { type PeerLink } from "../peer-link.js";
import { type HireCaps } from "../../domain/hiring.js";
import type { AgentContainers } from "../../domain/agent-containers.js";
import type { AiProvider, Clock, CredentialStore, ProviderRegistry, Store } from "../../ports.js";
/** One provider's web sign-in (P1): save a key (checked with the provider first), delete it, and the stored kind. */
export interface ProviderKeys {
    /** D49: the device-code sign-ins (OpenAI, ChatGPT account), made once by the server with its audit. */
    deviceSignIns?(onEvent: (kind: "provider.signin_started" | "provider.signed_in" | "provider.signin_expired" | "provider.signin_denied") => void): DeviceSignIns;
    /** Deletes the stored credential; whether there was one. */
    remove(): boolean;
    kind(): "chatgpt" | undefined;
    /** D59: stores a pasted token that already passed the provider's check (Claude). Absent: PUT is refused. */
    paste?(token: string): void;
    /** D59: the provider's own check of a pasted token; the cleaned token, or undefined. Required with `paste`. */
    check?(raw: string): string | undefined;
}
export interface ServerOptions {
    readonly port: number;
    readonly host?: string;
    readonly dataDir: string;
    /** Workspace every stored key carries (D20); one workspace in v1. */
    readonly workspaceId?: string;
    /** When set, each agent runs in its own container and turns go through it; otherwise agents are only what `providers` makes of them. */
    readonly containers?: AgentContainers;
    /** Created at start when no agent runs on its provider yet, so a fresh setup has someone to talk to. */
    readonly defaultAgent?: {
        name: string;
        providerId: string;
        model: string;
    };
    readonly webDir?: string;
    /** Test-only fake sign-in as the owner. Refused in public mode and from non-local requests. */
    readonly testLogin?: boolean;
    /** The machine's size, for refusing a per-agent request the host cannot give. Defaults to this machine. */
    readonly hostResources?: HostResources;
    /** Creates the HR agent on this provider if it does not exist. The provider must be registered. */
    readonly hrProviderId?: string;
    /** The HR agent's model; defaults to the provider id (right for the fake provider only). */
    readonly hrModel?: string;
    /** Spec 02.3 hiring caps; defaults 40 agents in total and 10 hires an hour. */
    readonly hireCaps?: HireCaps;
    /** Session limits in milliseconds. Defaults: 14 days idle, 30 days after sign-in. */
    readonly sessionIdleMs?: number;
    readonly sessionMaxMs?: number;
    readonly publicMode?: boolean;
    /** Owner 2FA is required even before enrolling (ORCIE_REQUIRE_2FA=1); public mode always requires it (spec 04 section 2). */
    readonly require2fa?: boolean;
    /** Where the server key file is (default: the platform's config folder); `serverKey` (base64) replaces the file. */
    readonly serverKeyPath?: string;
    readonly serverKey?: string;
    /** The repository folder, which the key file must stay out of. */
    readonly repoDir?: string;
    /** A header set by a trusted tunnel that carries the client address; read only when given (spec 04 section 2). */
    readonly clientAddressHeader?: string;
    /** Optional pre-seed (ORCIE_OWNER_EMAIL): the first Google sign-in with this verified email binds to the owner (L2.2). */
    readonly ownerEmail?: string;
    /** Where the Google sign-in client is kept (default: the file store in the data folder). */
    readonly credentials?: CredentialStore;
    /** Google's endpoints; tests inject one. With testLogin the fake issuer is used instead, and only then. */
    readonly googleIdp?: IdentityProvider;
    /** Providers by id. Defaults to the fake provider only. */
    readonly providers?: ProviderRegistry;
    /** Tests only (with testLogin): replies the built-in fake provider gives first, set before start-up's retries run (G4). */
    readonly fakeScript?: readonly ScriptedReply[];
    /** Tests only (with testLogin): the fake provider's first turn waits for POST /api/test/release, a start-up retry included (G4). */
    readonly fakeBlockFirstTurn?: boolean;
    /** Only with testLogin and the default registry: providers added next to the fake one (e2e of the ChatGPT sign-in, D49). */
    readonly testProviders?: readonly AiProvider[];
    /**
     * Providers the owner signs in to from the web (P1: POST /api/providers/:id/chatgpt, DELETE /api/providers/:id): OpenAI,
     * with a ChatGPT account. A registered provider missing here signs in another way (Claude: `orcie setup`): sign_in_not_here.
     */
    readonly providerKeys?: Readonly<Record<string, ProviderKeys>>;
    readonly clock?: Clock;
    /** Peer listener for direct pairing (C2, D44): same address rules as the external listener; absent means none opens. */
    readonly peer?: {
        readonly host: string;
        readonly port: number;
    };
    /** The name this instance shows to paired instances. Defaults to "Orcie". */
    readonly instanceName?: string;
    /** Background dialing and pings for peer links (default on). */
    readonly peerTimers?: boolean;
    /** External agents' listener (spec 07.5): loopback or a private-network address only; absent means none runs. */
    readonly external?: {
        readonly host: string;
        readonly port: number;
    };
    /** Whether agents may have a browser (B2). Defaults to BROWSER_AVAILABLE in browser-flag.ts; only tests pass true. */
    readonly browserAvailable?: boolean;
}
export interface RunningServer {
    readonly url: string;
    readonly store: Store;
    /** Test seam: link tokens that are still pending. */
    pendingSignInLinks(): number;
    /** A one-time owner sign-in link for this machine (spec 04 section 1). Valid for ten minutes, once. */
    newSignInLink(): string;
    stop(): Promise<void>;
    /** Waits for background work (the fake agent's replies). */
    idle(): Promise<void>;
    /** The external agents' listener's base URL, when it runs. */
    readonly externalUrl: string | null;
    /** Test seam: the peer link (C2). */
    readonly peers: PeerLink;
}
export declare function startServer(opts: ServerOptions): Promise<RunningServer>;
