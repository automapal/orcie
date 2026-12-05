import { type AgentOrg, type AgentProfile } from "@orcie/contract";
import type { Parsed } from "./messages.js";
export declare const EMPTY_PROFILE: AgentProfile;
/** A closed object with any of the three fields, each a string within PROFILE_LIMITS (counted in characters). */
export declare function parseProfile(raw: unknown): Parsed<Partial<AgentProfile>>;
/**
 * One field made safe to quote: control, line and paragraph separators, and format characters (zero-width, bidi) go; line
 * breaks become " | " so no line of the profile can start a forged speaker or header; angle brackets become look-alikes so it
 * cannot close or open a tag; the result is a JSON string, so quotes cannot end it either.
 */
export declare function neutralise(text: string): string;
/** The text appended to the agent's system instructions, or "" when the profile is empty. */
/**
 * The text appended to the agent's system instructions, or "" when there is nothing to say. Team and responsibilities (the org,
 * U3) come in as data like the rest, and only when set, so an agent without them keeps exactly the frame (and session) it had.
 * The manager id is never included: it identifies another agent and means nothing to this one.
 */
export declare function profileFrame(agentName: string, p: AgentProfile, org?: Pick<AgentOrg, "team" | "responsibilities">): string;
/**
 * Platform guidance for an agent with its own browser (agent-browser B2), appended to its system instructions. Adapted from
 * the legacy harness's browser note (harness/entrypoint.sh), under D38.
 */
export declare const BROWSER_NOTE: string;
/** Short stable hash of the framed text; a provider session made under another hash is not resumed. */
export declare const frameHash: (frame: string) => string;
