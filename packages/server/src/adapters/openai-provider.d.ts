import { type DeviceSignInOptions } from "./chatgpt-login.js";
import { type OpenAICredential } from "./openai-rules.js";
import type { AiProvider, ContainerRuntime, CredentialStore } from "../ports.js";
export declare const OPENAI_PROVIDER_ID = "openai";
/** How the stored OpenAI sign-in was made, for GET /api/providers. Never the credential. */
export declare function openaiKind(credentials: CredentialStore): OpenAICredential["kind"] | undefined;
export interface OpenAIProviderOptions {
    runtime: ContainerRuntime;
    credentials: CredentialStore;
    agentToken(agentId: string): string | undefined;
    fetch?: typeof fetch;
    /** Setup's sign-in on this machine: shows the owner the ChatGPT sign-in link and waits for it. */
    showLink?(url: string): void;
    modelAudit?(agentId: string, detail: string): void;
    /** Only for tests: fake hosts. */
    modelUpstream?: {
        chatgpt?: string;
        issuer?: string;
    };
}
export declare function createOpenAIProvider(opts: OpenAIProviderOptions): AiProvider;
/** The web sign-in for OpenAI (D49): device code (POST/GET/DELETE /api/providers/openai/signin…); DELETE /api/providers/openai signs out. */
export declare function openaiProviderKeys(credentials: CredentialStore, o?: Omit<DeviceSignInOptions, "credentials" | "onEvent">): {
    deviceSignIns: (onEvent: NonNullable<DeviceSignInOptions["onEvent"]>) => {
        start: (session: string) => Promise<{
            ok: true;
            value: import("./chatgpt-login.js").DeviceStart;
        } | {
            ok: false;
            code: import("./chatgpt-login.js").DeviceStartRefusal;
        }>;
        status(id: string, session: string): import("./chatgpt-login.js").DeviceStatus | undefined;
        cancel(id: string, session: string): boolean;
        cancelMine(session: string): boolean;
        close(): void;
    };
    remove: () => boolean;
    kind: () => "chatgpt" | undefined;
};
