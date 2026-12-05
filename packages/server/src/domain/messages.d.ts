import { type PostMessageBody } from "@orcie/contract";
/** `code` and `field`, when set, are stable for clients; `error` is for people and may change. */
export type Parsed<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: string;
    code?: string;
    field?: string;
};
export declare const MEMBER_TEXT_MAX = 8000;
/** Closed body: only the allowed fields, text 1..8000, valid clientMessageId, optional valid parentSeq. */
export declare function parsePostBody(raw: unknown): Parsed<PostMessageBody>;
/** A reply to a reply attaches to the same top-level message (spec 01 section 6). */
export declare function resolveParent(requested: number, parentOf: (seq: number) => number | null | undefined): number | undefined;
