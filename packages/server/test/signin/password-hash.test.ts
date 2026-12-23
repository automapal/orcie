// D109 password hashing: the production cost is fixed; a test-only cost travels in the hash, so verifying needs no option. [automapal-orcie-be-2]
import { describe, expect, it } from "vitest";
import { dummyHash, hashPassword, SCRYPT, verifyPassword } from "../../src/adapters/password-hash.js";

describe("password-hash cost", () => {
  it("hashes at scrypt logN 17, r 8, p 1 unless a test asks otherwise", async () => {
    expect(SCRYPT.logN).toBe(17);
    expect((await hashPassword("a long enough password")).startsWith("scrypt$17$8$1$")).toBe(true);
    expect((await dummyHash()).startsWith("scrypt$17$")).toBe(true);
  });

  it("a hash made at a lower cost verifies from its own parameters, and a wrong password does not", async () => {
    const h = await hashPassword("a long enough password", 12);
    expect(h.startsWith("scrypt$12$8$1$")).toBe(true);
    expect(await verifyPassword("a long enough password", h)).toBe(true);
    expect(await verifyPassword("a long enough passwore", h)).toBe(false);
    expect((await dummyHash(12)).startsWith("scrypt$12$")).toBe(true);
  });
});
