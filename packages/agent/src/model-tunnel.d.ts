import type { IncomingMessage, ServerResponse } from "node:http";
/**
 * D46: model calls tunnelled over the turn channel. The CLI in this container holds no provider credential; its base URL is
 * this service (/model/<provider>/…) and its key is the turn's model key. A call is announced on that turn's stream as a
 * `model_request` line; the server pulls the body (GET /modelbody/<id>), calls the provider with the real credential, and
 * streams the answer back (POST /modelresponse/<id>). Without a live turn there is nothing to call through, and every call
 * still open when its turn ends is cut.
 */
export declare const MODEL_BODY_MAX: number;
export declare const MODEL_PER_TURN = 8;
export declare const MODEL_FIRST_BYTE_MS = 300000;
export declare const PROVIDERS: readonly ["anthropic", "openai"];
/** Request headers passed on to the server. Never any credential; the server filters again (strip, then set). */
export declare const FORWARD_HEADERS: readonly ["content-type", "accept", "anthropic-version", "anthropic-beta", "openai-beta"];
/** The CLI's key: x-api-key (Anthropic) or a bearer token (OpenAI). */
export declare function modelKey(req: IncomingMessage): string | undefined;
export declare function forwardHeaders(req: IncomingMessage): Record<string, string>;
export declare function createModelTunnel(): {
    /** A new turn: returns its model key. */
    open(emit: (line: object) => void): string;
    /** The turn ended: every call still open is cut. */
    close(key: string): void;
    /** From the CLI: /model/<provider>/<path>. */
    request(req: IncomingMessage, res: ServerResponse, provider: string, path: string): void;
    /** From the server (agent token): the body of a call, once. */
    body(id: string, res: ServerResponse): void;
    /** From the server (agent token): the provider's answer, streamed to the CLI. */
    answer(id: string, req: IncomingMessage, res: ServerResponse): void;
};
