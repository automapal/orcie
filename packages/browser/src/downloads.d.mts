export const NAME_MAX: number;
export function safeName(raw: unknown, taken?: Set<string>): string;
export function createDownloads(o: {
  dir: string; partDir?: string; maxBytes: number; cancel: (guid: string) => unknown;
  onSaved: (f: { name: string; size: number }) => void;
  onRefused: (f: { name: string; reason: "over_cap"; maxBytes: number }) => void;
}): { begin(p: { guid: string; suggestedFilename?: string }): void; progress(p: { guid: string; state?: string; totalBytes?: number; receivedBytes?: number }): void; released(name: string): void };
