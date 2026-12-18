// #187 server command help and recovery wording. Author: automapal-orcie-be-3.
import { describe, expect, it } from "vitest";
import { cliUsage } from "../src/cli/ops.js";

describe("#187 top-level CLI help", () => {
  it("hides actions already handled by server setup while retaining the LAN recovery subcommand", () => {
    const help = cliUsage(true);
    expect(help).not.toContain("lan on");
    expect(help).not.toContain("connect");
    expect(help).toContain("lan off|status");
    expect(help).not.toContain("lan link");
  });

  it("keeps desktop CLI help unchanged", () => {
    expect(cliUsage(false)).toContain("lan on [--port=N] [--wait]");
  });
});
