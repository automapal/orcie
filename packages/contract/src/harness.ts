// Test harness interface (spec 10, Testability). Black-box tests use only this and HTTP.

/** Time moves only when a test advances it. */
export interface TestClock {
  now(): Date;
  advance(ms: number): void;
}

export interface TestServerOptions {
  /** Data folder; reuse the same one to restart on the same data. */
  readonly dataDir: string;
  /** Folder of built web client files to serve, if any. */
  readonly webDir?: string;
  /** Enables the fake sign-in. Refused when public mode is on. */
  readonly testLogin?: boolean;
  readonly publicMode?: boolean;
}

export interface TestServerHandle {
  /** Base URL of the running server (loopback). */
  readonly url: string;
  readonly clock: TestClock;
  readonly ai: FakeAiControl;
  /** Orderly shutdown. */
  stop(): Promise<void>;
  /** Abrupt kill: no cleanup, no flush. State on disk is whatever was durable. */
  kill(): Promise<void>;
  /** Start again on the same data folder. */
  restart(options?: Partial<TestServerOptions>): Promise<TestServerHandle>;
}

export interface FakeAiControl {
  /** Queue a scripted reply for the next turn. */
  reply(text: string): void;
  /** Make the next turn wait until `release()`. */
  blockNextTurn(): void;
  release(): void;
  /** Prompts the adapter received, for assertions on prompt contents. */
  prompts(): readonly string[];
}

export type StartTestServer = (options: TestServerOptions) => Promise<TestServerHandle>;
