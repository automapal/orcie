// Lead #44: the server answers 204 when HR's chat has no plan yet (it used to be a 404 the browser logged each time). The web
// reads 204 as "no plan", and still reads an older server's 404 the same way. Author: automapal-orcie-fe-3.
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";

const fetchOf = (status: number, body?: unknown) => vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;

describe("hire plan: none yet", () => {
  it("204 is no plan", async () => {
    const f = fetchOf(204);
    expect(await new Api({ fetch: f }).hirePlan("dm-hr")).toBeUndefined();
    expect(f).toHaveBeenCalledWith("/api/conversations/dm-hr/hire-plan", expect.anything());
  });
  it("an older server's 404 is no plan too; any other error still throws", async () => {
    expect(await new Api({ fetch: fetchOf(404, { error: "not_found" }) }).hirePlan("dm-hr")).toBeUndefined();
    await expect(new Api({ fetch: fetchOf(500, { error: "x" }) }).hirePlan("dm-hr")).rejects.toBeInstanceOf(ApiError);
  });
});
