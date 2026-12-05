import { type PairingCodeCreated, type PeerView } from "@orcie/contract";
import type { AuditLog, Clock } from "../ports.js";
import { type PeerIdentity } from "./peer-identity.js";
import type { PeerRow, PeerStore } from "./sqlite-peers.js";
export interface PeerLinkDeps {
    identity: PeerIdentity;
    name: string;
    store: PeerStore;
    audit: AuditLog;
    clock: Clock;
    /** Where the peer listener may open; undefined: no listener (accepting codes still works). */
    listen?: {
        host: string;
        port: number;
    };
    uiPort: number;
    /** Background dialing and pings; off in tests that drive `reconnectNow`. */
    timers?: boolean;
}
export type PeerResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    status: number;
    code: string;
    error: string;
};
/**
 * The other owner's name for their instance is untrusted text: compatibility-normalised, control characters, bidi overrides and
 * zero-width characters removed, spaces collapsed, at most PEER_LIMITS.nameMax; a reserved name gets " (peer)" (spec 04 section 5).
 */
export declare function cleanPeerName(raw: string): string;
export interface PeerLink {
    listener(): {
        host: string;
        port: number;
    } | null;
    createCode(label: string): Promise<PeerResult<PairingCodeCreated>>;
    cancelCode(id: string): Promise<boolean>;
    codeState(id: string): ReturnType<PeerStore["codeState"]>;
    accept(code: string): Promise<PeerResult<PeerRow>>;
    confirm(id: string, fingerprint: string): Promise<PeerResult<PeerRow>>;
    reject(id: string): Promise<PeerResult<PeerRow>>;
    cut(id: string): Promise<boolean>;
    view(p: PeerRow): Promise<PeerView>;
    connected(id: string): boolean;
    /** Dials every paired instance that has an address and no open session (the timer does this every 30 s). */
    reconnectNow(): Promise<void>;
    stop(): Promise<void>;
}
export declare function createPeerLink(d: PeerLinkDeps): PeerLink;
