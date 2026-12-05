import { type KeyObject } from "node:crypto";
export interface PeerIdentity {
    readonly instanceId: string;
    /** Raw 32-byte Ed25519 public key. */
    readonly publicKey: Buffer;
    readonly keyPem: string;
    readonly certPem: string;
}
/** A self-signed X.509 v3 certificate for an Ed25519 key. Peers pin the key, never the name or dates. */
export declare function selfSignedCert(priv: KeyObject, pub: KeyObject): string;
export declare const rawEd25519: (k: KeyObject) => Buffer;
export declare const instanceIdOf: (raw: Uint8Array) => string;
export declare function loadPeerIdentity(dataDir: string): PeerIdentity;
