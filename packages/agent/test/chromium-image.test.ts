// #217: every agent image carries the Debian 12 runtime dependencies installed by Playwright for Chromium. Author: automapal-orcie-be-3.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const packages = [
  "xvfb", "fonts-noto-color-emoji", "fonts-unifont", "libfontconfig1", "libfreetype6", "xfonts-scalable",
  "fonts-liberation", "fonts-ipafont-gothic", "fonts-wqy-zenhei", "fonts-tlwg-loma-otf", "fonts-freefont-ttf",
  "libasound2", "libatk-bridge2.0-0", "libatk1.0-0", "libatspi2.0-0", "libcairo2", "libcups2", "libdbus-1-3",
  "libdrm2", "libgbm1", "libglib2.0-0", "libnspr4", "libnss3", "libpango-1.0-0", "libx11-6", "libxcb1",
  "libxcomposite1", "libxdamage1", "libxext6", "libxfixes3", "libxkbcommon0", "libxrandr2",
];

describe("#217 agent image Chromium dependencies", () => {
  for (const image of ["Dockerfile", "Dockerfile.gemini", "Dockerfile.codex"]) {
    it(`${image} installs the Playwright Chromium packages`, () => {
      const dockerfile = readFileSync(join(root, image), "utf8");
      for (const pkg of packages) expect(dockerfile, `${image}: ${pkg}`).toMatch(new RegExp(`\\b${pkg}\\b`));
    });
  }
});
