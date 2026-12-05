/** Where the key file lives: $XDG_CONFIG_HOME when set, else the platform's config folder, in automapal-orcie/. */
export declare function defaultKeyPath(env?: NodeJS.ProcessEnv): string;
export interface ServerKey {
    /** The key bytes, or undefined when it cannot be had without making a new one and `create` is false. */
    load(create: boolean): Buffer | undefined;
}
/** Refuses a key path inside the data folder or the repository: a backup of either must not carry the key. */
export declare function openServerKey(opts: {
    path?: string;
    envKey?: string;
    dataDir: string;
    repoDir?: string;
}): ServerKey;
/** A key for one purpose, derived from the server key, so one use can never stand in for another. */
export declare const derive: (key: Buffer, purpose: string) => NonSharedBuffer;
/** Stored next to what the key protects, to tell a missing or replaced key from a wrong code. */
export declare const keyFingerprint: (key: Buffer) => string;
