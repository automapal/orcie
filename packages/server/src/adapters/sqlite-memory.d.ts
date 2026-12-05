import type { MemoryStore } from "../ports.js";
/** Words worth matching on. The per-turn block skips short words (noise); an explicit recall query keeps 3-letter ones. */
export declare const keywords: (text: string, minLength?: number) => string[];
export declare function openSqliteMemory(dataDir: string, workspaceId: string): MemoryStore & {
    close(): void;
};
