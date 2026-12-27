// #2457: which shell variables `orcie up` passes on to the server. ORCIE_SHARED_AGENTS is passed through (C3 stays off unless it is
// set to 1, server.ts sharedAgentsOn); anything off the list is not. [automapal-orcie-be-3]
import { describe, expect, it } from "vitest";
import { passthroughEnv, SERVER_ENV_PASSTHROUGH } from "../../src/cli/ops.js";

describe("orcie up: the server env allow-list", () => {
  it("passes ORCIE_SHARED_AGENTS and ORCIE_PEER_HOST on, and nothing that isn't listed", () => {
    expect(SERVER_ENV_PASSTHROUGH).toContain("ORCIE_SHARED_AGENTS");
    expect(passthroughEnv({ ORCIE_SHARED_AGENTS: "1", ORCIE_PEER_HOST: "100.101.7.3", AWS_SECRET_ACCESS_KEY: "x", ORCIE_HR: "0", NODE_OPTIONS: "--inspect" }))
      .toEqual({ ORCIE_SHARED_AGENTS: "1", ORCIE_PEER_HOST: "100.101.7.3" });
  });
  it("#194: passes the disk-limit switch and sizes on, so the unit env file's ORCIE_DISK_LIMIT=0 reaches the server [automapal-orcie-be-4]", () => {
    expect(passthroughEnv({ ORCIE_DISK_LIMIT: "0", ORCIE_DISK_GB: "40", ORCIE_BROWSER_DISK_GB: "4" }))
      .toEqual({ ORCIE_DISK_LIMIT: "0", ORCIE_DISK_GB: "40", ORCIE_BROWSER_DISK_GB: "4" });
  });
  it("drops unset and empty values, so C3 stays off when the shell doesn't set it", () => {
    expect(passthroughEnv({ ORCIE_SHARED_AGENTS: "", ORCIE_PEER_HOST: undefined })).toEqual({});
  });
});
