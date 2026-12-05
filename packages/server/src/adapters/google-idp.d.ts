import { type KeyObject } from "node:crypto";
export interface IdClaims {
    sub: string;
    email: string;
    emailVerified: boolean;
    name: string;
}
export interface IdentityProvider {
    readonly name: "google" | "fake";
    authorizeUrl(p: {
        clientId: string;
        redirectUri: string;
        state: string;
        nonce: string;
        codeChallenge: string;
    }): string;
    /** Exchanges a code for an ID token (a JWT), or throws. */
    exchange(p: {
        code: string;
        codeVerifier: string;
        clientId: string;
        clientSecret: string;
        redirectUri: string;
    }): Promise<string>;
    /** Signing keys (JWK) by key id. */
    keys(): Promise<Map<string, KeyObject>>;
    readonly issuers: readonly string[];
}
export declare const pkceChallenge: (verifier: string) => string;
/**
 * Checks an ID token: RS256 signature by a current key of the provider, issuer, audience (the client id), expiry (and issued
 * not in the future, 5 minutes of skew), the nonce of this flow, and a verified email. Undefined when anything fails.
 */
export declare function verifyIdToken(idp: IdentityProvider, token: string, p: {
    clientId: string;
    nonce: string;
    now: Date;
}): Promise<IdClaims | undefined>;
/** Google's endpoints. Keys are fetched and cached for an hour. */
export declare function createGoogleIdp(doFetch?: typeof fetch): IdentityProvider;
/**
 * The test issuer (ORCIE_TEST_LOGIN=1 only). `issue` stands in for the user at Google's consent screen: it makes a code bound
 * to the flow's client, redirect address, PKCE challenge and nonce. `exchange` then enforces all of them, once.
 */
export declare function createFakeIdp(clock: {
    now(): Date;
}): IdentityProvider & {
    issue(p: {
        clientId: string;
        redirectUri: string;
        challenge: string;
        nonce: string;
        sub: string;
        email: string;
        verified: boolean;
        name?: string;
    }): string;
};
