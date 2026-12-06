export declare const SCRIPT_TOOLS: string[];
export declare const BLANK: string;
export declare function valueForms(v: string): string[];
export declare function blankText(s: string, values: string[]): string;
export declare function blankDeep(x: unknown, values: string[], depth?: number): unknown;
export interface GuardPage { loaderOf(targetId: string): Promise<string | undefined>; urls(): Promise<string[]> }
export interface FillGuard {
  before(name: string, args: unknown, page: GuardPage): Promise<{ allow: true } | { allow: false; reason: string }>;
  after(name: string, page: GuardPage): Promise<void>;
  scripted(origin: string): boolean;
  filled(targetId: string, loaderId: string, secret: string, account?: string): void;
  outLine(line: string): string;
  reset(): void;
  readonly holding: boolean;
}
export declare function createFillGuard(store?: { load(): unknown; save(origins: string[]): void }): FillGuard;
