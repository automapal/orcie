export declare class RfbRefused extends Error {
}
export declare class RfbClientFilter {
    private readonly inputAllowed;
    private buf;
    private stage;
    private v33;
    /** Keys and buttons the owner left pressed, from the messages let through: released when control goes back (QA on ba5f01c). */
    private readonly keysDown;
    private buttons;
    private x;
    private y;
    /** Called for each input message; true lets it through. */
    constructor(inputAllowed: () => boolean);
    /** Feeds bytes from the page; returns the bytes to forward to the sidecar. Throws RfbRefused to end the connection. */
    push(data: Buffer): Buffer;
    /**
     * Key-ups for every key still down and a pointer event with no buttons, for the sidecar when control goes back to the agent or
     * the view closes, so the agent never inherits a held key such as Ctrl. Empty when nothing is held or before the handshake.
     */
    releaseAll(): Buffer;
    /** The whole length of the message at the start of `b`, undefined until enough bytes are there to know it. */
    private messageLength;
}
