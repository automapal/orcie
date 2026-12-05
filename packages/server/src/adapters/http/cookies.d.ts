export declare const sessionCookieName: (publicMode: boolean) => "__Host-sid" | "sid";
export declare const preSigninCookieName: (publicMode: boolean) => "__Host-orcie_pre" | "orcie_pre";
/** The session cookie: never sent cross-site. */
export declare function sessionCookieAttrs(o: {
    publicMode: boolean;
    maxAgeSec: number;
}): string;
/**
 * The pre-sign-in cookie that ties a Google callback to the browser that started it. SameSite=Lax, because the callback is a
 * top-level navigation back from Google, which a Strict cookie would not survive. Short-lived and single use.
 */
export declare function preSigninCookie(o: {
    publicMode: boolean;
    value: string;
    maxAgeSec: number;
}): string;
export declare function readCookie(header: string | undefined, name: string): string | undefined;
