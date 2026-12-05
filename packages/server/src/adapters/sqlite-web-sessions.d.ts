/** One browser sign-in. Only the sha256 of the cookie token is stored, never the token. Times are epoch milliseconds. */
export interface WebSession {
    csrf: string;
    created: number;
    last: number;
    /** Passed the second factor (spec 04 section 2). */ passed: boolean;
    /** Whose sign-in it is ("owner" for the owner). */ personId: string;
    /** A random id the owner sees in the sessions list; never the cookie or its hash. */ publicId: string;
}
export interface WebSessionRow extends WebSession {
    keyHash: string;
}
export interface WebSessionStore {
    get(keyHash: string): WebSession | undefined;
    /** Adds a sign-in and ends that person's earliest-added ones beyond `max` (spec 04 section 1: per person). */
    add(keyHash: string, s: WebSession, max: number): void;
    touch(keyHash: string, last: number): void;
    delete(keyHash: string): void;
    /** Ends every sign-in but `keep`; with `unpassedOnly`, only those that have not passed 2FA. */
    deleteOthers(keep: string, unpassedOnly: boolean): void;
    list(): WebSessionRow[];
    byPublicId(publicId: string): WebSessionRow | undefined;
    /** Ends every sign-in of a person; returns their key hashes, so live streams can be cut. */
    deletePerson(personId: string): string[];
    /** Removes every sign-in past the idle or absolute limit. */
    purge(now: number, idleMs: number, maxMs: number): void;
    close(): void;
}
/** Browser sign-ins kept in the database, so they survive a restart (`./orcie down` then `up`). */
export declare function openSqliteWebSessions(dataDir: string, workspaceId: string): WebSessionStore;
