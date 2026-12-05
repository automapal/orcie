import { type RequestAnswer, type RequestKind, type RequestUrgency, type RequestView } from "@orcie/contract";
export declare const APPROVAL_OPTIONS: readonly ["approve", "deny"];
/** Open approvals expire, and unused grants lapse, this long after they start (spec 05.4). */
export declare const APPROVAL_TTL_MS: number;
/** A fyi at most once a minute per agent, the last 20 kept (spec 05.2). */
export declare const FYI_LIMITS: {
    readonly perMinute: 1;
    readonly kept: 20;
};
export interface Ask {
    readonly kind: RequestKind;
    readonly title: string;
    readonly body?: string;
    readonly options?: readonly string[];
    readonly urgency: RequestUrgency;
    readonly action?: string;
    readonly conversationId?: string;
}
/** What an agent may ask (contract: ask_owner). Returns the reason as a string when refused. */
export declare function parseAsk(v: unknown): Ask | string;
/** The owner's answer (contract: AnswerRequestBody). Exactly one of {option} or {text}; approvals take {option} 0 or 1 only. */
export declare function parseAnswer(v: unknown, r: Pick<RequestView, "kind" | "options">): RequestAnswer | string;
/** Snooze length in minutes, 5 to 10080; undefined when the body is not exactly {minutes}. */
export declare function parseSnooze(v: unknown): number | undefined;
/** The grant is bound to the hash of the exact action text (spec 05.4): UTF-8 bytes, no trimming or normalising. */
export declare const actionHash: (action: string) => string;
export declare const urgencyRank: (u: RequestUrgency) => 1 | 0 | 2;
/** Open requests: urgency, then oldest first (spec 05.3). */
export declare const openOrder: (a: RequestView, b: RequestView) => number;
/**
 * The owner's answer as one message (spec 05.3, lead's ruling with backend's review): a tag built by the server holding only the
 * request id and the chosen option, then free text as written. The agent's title and labels are its own untrusted text, so none of
 * it goes into a message the owner authors; the option is its index, as check_request reports it.
 */
export declare function answerMessage(r: Pick<RequestView, "id" | "kind">, a: RequestAnswer): string;
