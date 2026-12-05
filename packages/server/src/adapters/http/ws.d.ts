import type { Duplex } from "node:stream";
export declare class WsConn {
    private readonly sock;
    private buf;
    private frag;
    closed: boolean;
    onMessage: (data: Buffer) => void;
    onClose: () => void;
    constructor(sock: Duplex, head?: Buffer);
    private end;
    private feed;
    private frame;
    send(data: Buffer): void;
    close(code?: number): void;
}
/** Answers the upgrade (101) with the given subprotocol, or refuses it with a status. */
export declare function acceptUpgrade(headers: Record<string, string | string[] | undefined>, sock: Duplex, head: Buffer, protocol: string): WsConn | undefined;
export declare function refuseUpgrade(sock: Duplex, status: number): void;
