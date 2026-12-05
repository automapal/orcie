import type { CredentialStore } from "../ports.js";
import { type OpenAICredential } from "./openai-rules.js";
export declare const OPENAI_PROVIDER = "openai";
export declare const AUTH_ISSUER = "https://auth.openai.com";
/** The Codex CLI's public OAuth client (codex-rs/login/src/auth/manager.rs, CLIENT_ID). */
export declare const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Codex's fixed callback port; the client is registered for http://127.0.0.1:<port>/auth/callback. */
export declare const CALLBACK_PORT = 1455;
interface TokenResponse {
    access_token?: unknown;
    refresh_token?: unknown;
    id_token?: unknown;
    expires_in?: unknown;
}
/** Builds the stored credential from a token response; undefined if it isn't a usable ChatGPT sign-in. */
export declare function credentialFrom(t: TokenResponse, now: number, previous?: OpenAICredential): OpenAICredential | undefined;
export interface ChatGPTLoginOptions {
    credentials: CredentialStore;
    fetch?: typeof fetch;
    /** Only for tests: a fake issuer, and port 0. */
    issuer?: string;
    port?: number;
    now?(): number;
}
export interface ChatGPTLogin {
    /** Open this in a browser on this machine. */
    readonly url: string;
    /** Settles when the sign-in is stored (resolves) or failed, timed out or was cancelled (rejects, with no token in the error). */
    readonly done: Promise<void>;
    cancel(): void;
}
/**
 * The CLI's browser sign-in, for `orcie provider signin openai --browser` on the server's machine only (D49: the web uses
 * device code). Listens on 127.0.0.1:1455 for OpenAI's redirect, for up to 10 minutes. One at a time: a new
 * one cancels the last. The callback must carry our `state`; the code is exchanged with our PKCE verifier, so a code alone
 * (from another flow or a guess) is useless.
 */
export declare function startChatGPTLogin(o: ChatGPTLoginOptions): Promise<ChatGPTLogin>;
/** The only host a verification link may be on (QA, D49): anything else is refused, never shown. */
export declare const SIGNIN_HOST = "auth.openai.com";
export type DeviceStatus = "waiting" | "done" | "expired" | "denied";
export type DeviceStartRefusal = "signin_in_progress" | "device_code_unavailable" | "provider_unreachable";
export interface DeviceStart {
    id: string;
    verificationUrl: string;
    userCode: string;
    expiresAt: string;
}
export interface DeviceSignInOptions {
    credentials: CredentialStore;
    fetch?: typeof fetch;
    now?(): number;
    /**
     * Only for tests: a fake issuer for the device-code calls and the exchange (the e2e override, ORCIE_TEST_OPENAI_ISSUER,
     * changes only this); the base the link is built from (default OpenAI's own, whatever the issuer is) and the host it must
     * be on; and fast polling.
     */
    issuer?: string;
    linkIssuer?: string;
    signinHost?: string;
    minIntervalMs?: number;
    /** Audit: started, signed_in, expired, denied (never the code or a token). */
    onEvent?(kind: "provider.signin_started" | "provider.signed_in" | "provider.signin_expired" | "provider.signin_denied"): void;
}
/**
 * The server's device-code sign-ins (D49). One runs at a time; it belongs to the session that started it (another gets
 * undefined, i.e. 404) and ends when OpenAI's code does. The user code is returned once, by start, and kept only in memory
 * for polling OpenAI; the page polls status only.
 */
export declare function createDeviceSignIns(o: DeviceSignInOptions): {
    start: (session: string) => Promise<{
        ok: true;
        value: DeviceStart;
    } | {
        ok: false;
        code: DeviceStartRefusal;
    }>;
    /** The flow's status for the session that started it; undefined (404) for any other id or session. */
    status(id: string, session: string): DeviceStatus | undefined;
    /** Cancels the session's own flow; false (404) for any other id or session. */
    cancel(id: string, session: string): boolean;
    /** Cancels this session's own waiting flow, without its id (a reloaded page); false (404) if it has none. */
    cancelMine(session: string): boolean;
    /** Stops polling (server shutdown). */
    close(): void;
};
export type DeviceSignIns = ReturnType<typeof createDeviceSignIns>;
/**
 * The stored ChatGPT credential, refreshed first if its access token expires within 5 minutes. Refresh tokens are single-use
 * (rotated), so concurrent callers share one refresh. Undefined when not signed in or the refresh was refused (sign in again).
 */
export declare function freshChatGPTCredential(credentials: CredentialStore, o?: {
    fetch?: typeof fetch;
    issuer?: string;
    now?(): number;
}): Promise<string | undefined>;
/**
 * ORCIE_TEST_OPENAI_ISSUER (e2e only, D49): where the device-code calls, the exchange and the refresh go instead of
 * auth.openai.com. Honoured only with ORCIE_TEST_LOGIN=1 and only on a loopback http(s) address; otherwise ignored, so a real
 * install always talks to OpenAI. A release build refuses to start with any ORCIE_TEST_ setting at all (main.ts).
 */
export declare function testOpenAIIssuer(env: Readonly<Record<string, string | undefined>>): string | undefined;
export {};
