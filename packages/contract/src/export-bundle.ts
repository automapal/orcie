// D131 (owner, 2026-12-16): export and import from the UI. Shapes only (design `docs/design/d131-export-import.md`); nothing
// serves these yet. Author: automapal-backend-dev.

/** The first bytes of a bundle file, then one header line (JSON), then the encrypted stream. */
export const BUNDLE_MAGIC = "orcie-bundle\n";
export const BUNDLE_VERSION = 1;
/** Passphrase rules: at least 12 characters (after NFC), at most 1024; never stored, logged or sent anywhere but this request. */
export const PASSPHRASE_MIN = 12;
export const PASSPHRASE_MAX = 1024;
/** scrypt work factors written by an export; an import refuses a header outside these bounds (no downgrade, no CPU bomb). */
export const KDF = { name: "scrypt", N: 131072, r: 8, p: 1, saltBytes: 16 } as const;
// QA on f79adf80: maxN 2^18 at r=8 is 256 MiB per attempt; the reader passes scrypt a maxmem of 288 MiB to match.
export const KDF_LIMITS = { minN: 131072, maxN: 262144, r: 8, maxP: 4, maxmemBytes: 288 * 1024 ** 2 } as const;
/** Plaintext bytes per encrypted chunk (AES-256-GCM, a counter nonce, the header's hash and a last-chunk flag in the AAD). */
export const CHUNK_BYTES = 65536;
/** Largest bundle an import accepts, and the most a bundle may unpack to (checked while unpacking, before anything is applied). */
export const BUNDLE_MAX_BYTES = 50 * 1024 ** 3;
export const UNPACKED_MAX_BYTES = 100 * 1024 ** 3;

export type ExportScope =
  | { kind: "agents"; agentIds: string[] } // one agent or a picked set (1..200)
  | { kind: "team"; rootAgentId: string } // the agent and everyone under it in the org chart
  | { kind: "workspace" };

export interface ExportRequest {
  scope: ExportScope;
  /** The agents' browser sign-ins (cookies, local storage): live logins, shown with a warning. Default false. */
  browser?: boolean;
  /** Vault entries granted to the exported agents (all entries for `workspace`), re-sealed under the passphrase. Default false. */
  vault?: boolean;
  passphrase: string;
}

/** The header line, in clear (authenticated: its SHA-256 is in every chunk's AAD). Never holds a name, email or secret. */
export interface BundleHeader {
  magic: "orcie-bundle";
  version: 1;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string /* base64url */ };
  createdAt: string;
  scope: "agents" | "team" | "workspace";
  includes: { browser: boolean; vault: boolean };
}

/** GET /api/exports: the exports kept now (running, ready or failed), latest first. */
export interface ExportList { exports: ExportView[] }

export type ExportState = "running" | "ready" | "failed" | "expired";
export interface ExportView {
  id: string;
  state: ExportState;
  scope: ExportScope["kind"];
  agents: number;
  bytes?: number;
  sha256?: string; // of the whole file, for the owner to compare after a copy
  createdAt: string;
  /** A ready file is kept 24 h, then deleted (the data it came from is untouched either way). */
  expiresAt?: string;
  failure?: "disk_full" | "agent_running_export" | "internal";
  /** While running: bytes written so far of an estimate (web, f.d. 11967b9b). */
  progress?: { done: number; total: number };
}

/** What an import would do, from a fully decrypted and checked bundle; nothing is written before `apply`. */
export interface ImportPreview {
  id: string;
  agents: Array<{ name: string; newName?: string /* when the name is taken here */; conversations: number; messages: number; notes: number; dataBytes: number; browser: boolean;
    /** QA on f79adf80 (slice 3): every setting above a fresh hire's default, so a handed-over bundle can't add a sudo agent unseen. */
    raised: { sudo?: true; web?: true; browser?: true; diskGb?: number; autonomy?: true; dailyBudget?: number /* money only */; dailyTokens?: number; dailyActions?: number; vaultGrants?: number } }>;
  rooms: Array<{ title: string; agents: number; linked: boolean /* some members stay on the source: a linked shared room */ }>;
  vaultEntries: number;
  people: number; // workspace only: members come back as invited, never signed in
  schedules: number; // reminders, tasks and autonomy schedules, all paused on import
  warnings: Array<"browser_signins" | "vault" | "names_changed" | "provider_not_signed_in" | "newer_version">;
}

export type ImportFailure =
  | "not_a_bundle" | "version_unsupported" | "kdf_out_of_bounds" | "wrong_passphrase_or_damaged" | "too_large"
  | "bad_entry" /* a path, link or row that fails the checks */ | "too_many_attempts" | "expired" | "disk_full";

export interface ImportResult {
  agents: Array<{ sourceId: string; id: string; name: string; dmId: string /* its DM here, for the page to link */ }>;
  rooms: number;
  messages: number;
  vaultEntries: number;
  schedulesPaused: number;
}
