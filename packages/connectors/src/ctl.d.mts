// Types for ctl.mjs (#642 slice 3). Author: [automapal-orcie-be-2]
export declare const COMMANDS: ReadonlySet<string>;
export declare const LIMITS: { readonly args: number; readonly argChars: number; readonly envNames: number; readonly valueChars: number; readonly line: number };
export declare const BASE_ENV: Readonly<Record<string, string>>;
export declare function check(req: unknown): { refused: string } | { refused?: undefined; command: string; args: string[]; env: Record<string, string> };
