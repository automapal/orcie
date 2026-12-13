import { describe, expect, it } from "vitest";
import { CONNECT_ERROR_CODES, connectErrorText } from "../src/cloud-connect.js";

describe("D110 connect error texts", () => {
  it("every code has its own text; an unknown code gets the generic one; none gets nothing", () => {
    const generic = connectErrorText("something_new");
    expect(generic).toMatch(/Connect/);
    const texts = CONNECT_ERROR_CODES.map((c) => connectErrorText(c));
    for (const t of texts) expect(t).not.toBe(generic);
    expect(new Set(texts).size).toBe(texts.length);
    expect(connectErrorText(undefined)).toBe("");
  });
});
