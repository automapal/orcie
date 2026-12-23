import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build script
import { unlistedPackages } from "../../../../scripts/notice-gate.mjs";

const notices = "## qrcode-generator 2.0.4\n\nLicence: MIT.\n\n## @scope/pkg 1.0.0\n";
const inputs = ["packages/server/src/main.ts", "node_modules/qrcode-generator/dist/qrcode.mjs", "node_modules/@scope/pkg/index.js"];
const at = (v: Record<string, string>) => (dir: string) => { const n = dir.replace("node_modules/", ""); if (!(n in v)) throw new Error("none"); return v[n]; };

describe("bundle gate: npm packages in the server bundle", () => {
  it("passes a package listed at the bundled version, scoped or not", () => {
    expect(unlistedPackages(inputs, notices, at({ "qrcode-generator": "2.0.4", "@scope/pkg": "1.0.0" }))).toEqual([]);
  });
  it("fails when the bundled version is not the listed one", () => {
    expect(unlistedPackages(inputs, notices, at({ "qrcode-generator": "2.0.5", "@scope/pkg": "1.0.0" }))).toEqual([inputs[1]]);
  });
  it("fails a package with no heading, and one whose package.json can't be read", () => {
    expect(unlistedPackages(inputs, "## other 1.0.0\n", at({ "qrcode-generator": "2.0.4", "@scope/pkg": "1.0.0" }))).toEqual([inputs[1], inputs[2]]);
    expect(unlistedPackages(inputs, notices, at({ "qrcode-generator": "2.0.4" }))).toEqual([inputs[2]]);
  });
});
