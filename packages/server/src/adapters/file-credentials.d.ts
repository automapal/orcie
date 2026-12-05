import type { CredentialStore } from "../ports.js";
/** One file per credential, mode 600, in `<dataDir>/credentials/<workspace>/<kind>/`, directories 700. */
export declare function openFileCredentials(dataDir: string, workspaceId: string): CredentialStore;
