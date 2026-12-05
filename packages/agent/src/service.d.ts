import { type Server } from "node:http";
import { type Runner } from "./claude.js";
/** D61: a turn's stream sends this every PING_MS, so a long quiet stretch (a test run, a CI wait) never looks like a dead turn. */
export declare const PING_MS = 30000;
/** Constant-time token check (ARCHITECTURE section 7). */
export declare function tokenMatches(header: string | undefined, token: string): boolean;
/** The agent service: health without a token, everything else needs the agent token. */
/**
 * `port` turns on the hook endpoints (/decide, /posttool) and passes the hook its per-turn token. `sweep` runs at the end of every
 * turn with the pids of the CLIs still running (D39 rule 4); main.ts gives it only inside the container.
 */
/** The hook's tool rule is the runner's own (`runner.decide`); there is no default. */
export declare function createAgentService(opts: {
    token: string;
    runner: Runner;
    toolUrl?: string;
    toolTimeoutMs?: number;
    maxTurns?: number;
    maxQueued?: number;
    pingMs?: number;
    port?: number;
    sweep?: (keep: number[]) => void;
}): Server;
