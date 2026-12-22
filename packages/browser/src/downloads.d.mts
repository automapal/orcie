export const NAME_MAX: number;
export function safeName(raw: unknown, taken?: Set<string>, exists?: (name: string) => boolean): string;
export function createDownloads(o: {
  dir: string; partDir?: string; maxBytes: number; cancel: (guid: string) => unknown;
  onSaved: (f: { name: string; size: number; url?: string }) => void;
  onRefused: (f: { name: string; reason: "over_cap"; maxBytes: number; url?: string; size?: number }) => void;
}): {
  begin(p: { guid: string; suggestedFilename?: string; url?: string }): void;
  progress(p: { guid: string; state?: string; totalBytes?: number; receivedBytes?: number }): void;
  released(name: string): void;
  urlOf(name: string): string | undefined;
  limits(cap: unknown, list: unknown): { maxBytes: number; allowed: number };
  readonly maxBytes: number;
};
export const CHUNK_MAX: number;
export function listSaved(dir: string): { name: string; size: number }[];
export function readSaved(dir: string, name: unknown, offset: unknown, len: unknown): { data: string; offset: number; size: number; done: boolean } | { error: string };
export function dropSaved(dir: string, name: unknown): { ok: true } | { error: string };
