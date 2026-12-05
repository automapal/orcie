import type { PeerState } from "@orcie/contract";
export interface CodeRow {
    id: string;
    label: string;
    secret: Buffer;
    expiresAt: string;
}
export type CodeState = "waiting" | "accepted" | "expired" | "cancelled" | "spoiled";
export type TakeResult = {
    ok: true;
    code: CodeRow;
} | {
    ok: false;
    reason: "spoiled" | "used" | "expired" | "cancelled" | "unknown";
};
export interface PeerRow {
    id: string;
    instanceId: string;
    name: string;
    key: Buffer;
    address: string;
    state: PeerState;
    confirmedByMe: boolean;
    confirmedByPeer: boolean;
    createdAt: string;
    lastSeenAt?: string;
}
export interface PeerStore {
    addCode(c: CodeRow): void;
    /** Waiting codes not past `now`. */
    codes(now: Date): CodeRow[];
    /**
     * Takes a waiting code for use: from here it is no longer waiting, so it works once and a wrong proof spoils it. Its secret is
     * erased when it ends; its state is kept for PEER_LIMITS.codeStateKeepMs (the code panel polls it).
     */
    takeCode(id: string, now: Date): TakeResult;
    endCode(id: string, state: "accepted" | "spoiled", now: Date, peerId?: string): void;
    codeState(id: string, now: Date): {
        state: CodeState;
        expiresAt: string;
        peerId?: string;
    } | undefined;
    cancelCode(id: string, now: Date): boolean;
    /** Codes before their expiry that are waiting, or were spoiled (so a second try still hears "spoiled"). */
    liveCodes(now: Date): number;
    /** Any row with this key, cut ones included (a cut peer that comes back is told so). */
    anyByKey(key: Uint8Array): PeerRow | undefined;
    peers(): PeerRow[];
    peer(id: string): PeerRow | undefined;
    /** The paired (not cut) instance with this key. */
    byKey(key: Uint8Array): PeerRow | undefined;
    byInstance(instanceId: string): PeerRow | undefined;
    addPeer(p: PeerRow): void;
    update(id: string, change: Partial<Pick<PeerRow, "state" | "confirmedByMe" | "confirmedByPeer" | "name" | "lastSeenAt">>): void;
}
export declare function openSqlitePeers(dataDir: string, workspaceId: string): PeerStore & {
    close(): void;
};
