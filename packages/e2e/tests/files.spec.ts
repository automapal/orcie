import { expect, test } from "@playwright/test";
import { FILE_NAME_HEADER, FILE_URL_PATTERN } from "@orcie/contract";
import { CSRF, ECHO_DM, raw, signInAsOwner } from "./helpers";

// G5 (D15) end to end over the API: the owner uploads a file, sends it with a message, the message carries the attachment,
// and the download serves the same bytes with the safe headers. Markup is never served as itself, and without a session the
// file is a 401 like every route.

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6300010000050001" + "0d0a2db40000000049454e44ae426082",
  "hex",
);

test("upload, send with a message, download: same bytes, safe headers, 401 without a session", async ({ request }) => {
  const s = await signInAsOwner(request);
  const up = await request.post(`/api/files?conversationId=${ECHO_DM}`, {
    data: PNG,
    headers: { [CSRF]: s.csrfToken, [FILE_NAME_HEADER]: encodeURIComponent("pixel ü.png"), "content-type": "text/html" },
  });
  expect(up.status()).toBe(201);
  const f = (await up.json()) as { id: string; url: string; name: string; contentType: string; size: number };
  expect(f.url).toMatch(FILE_URL_PATTERN);
  expect(f).toMatchObject({ name: "pixel ü.png", contentType: "image/png", size: PNG.length }); // the type comes from the bytes

  const sent = await request.post(`/api/conversations/${ECHO_DM}/messages`, {
    data: { text: `with a file ${Date.now()}`, clientMessageId: `f-${Date.now()}`, attachmentIds: [f.id] },
    headers: { [CSRF]: s.csrfToken },
  });
  expect(sent.ok()).toBe(true);
  const msg = ((await sent.json()) as { message: { attachments?: { url: string }[] } }).message;
  expect(msg.attachments?.map((a) => a.url)).toEqual([f.url]);

  const again = await request.post(`/api/conversations/${ECHO_DM}/messages`, {
    data: { text: "twice", clientMessageId: `f2-${Date.now()}`, attachmentIds: [f.id] },
    headers: { [CSRF]: s.csrfToken },
  });
  expect(again.status(), "an upload is attached once").toBe(400);

  const dl = await request.get(f.url);
  expect(dl.status()).toBe(200);
  expect(Buffer.from(await dl.body()).equals(PNG)).toBe(true);
  const h = dl.headers();
  expect(h["content-type"]).toBe("image/png");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["content-security-policy"]).toContain("sandbox");
  expect(h["content-disposition"]).toMatch(/^inline; /);

  const anon = await raw("GET", f.url);
  expect(anon.status).toBe(401); // the app-wide sign-in gate, as for every route
});

test("markup is stored as octet-stream and downloaded as an attachment", async ({ request }) => {
  const s = await signInAsOwner(request);
  const up = await request.post(`/api/files?conversationId=${ECHO_DM}`, {
    data: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"),
    headers: { [CSRF]: s.csrfToken, [FILE_NAME_HEADER]: "x.svg" },
  });
  expect(up.status()).toBe(201);
  const f = (await up.json()) as { url: string; contentType: string };
  expect(f.contentType).toBe("application/octet-stream");
  const dl = await request.get(f.url);
  expect(dl.headers()["content-type"]).toBe("application/octet-stream");
  expect(dl.headers()["content-disposition"]).toMatch(/^attachment; /);
});
