// jsdom ships no types and the server has no @types/jsdom (only apps/web uses jsdom, as a vitest environment).
// vault-fill.test.ts needs only this much of it; the rest is typed loosely on purpose.
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string; runScripts?: "dangerously" | "outside-only" });
    readonly window: Window & typeof globalThis & { eval(code: string): unknown };
  }
}
