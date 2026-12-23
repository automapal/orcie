// D138b / D140: the DeepSeek key box in Settings → AI providers. The key is sent once as {token}, cleared from the field on send
// whatever the answer, never shown again, and each refusal gets its own words, in both languages. Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SignedOutError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { ProvidersSection } from "../../src/Providers";

const KEY = "sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3";
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const mk = (save: (id: string, pasted: string) => Promise<void>) => ({
  providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }, { id: "deepseek", label: "deepseek", signedIn: false }]),
  saveProviderKey: vi.fn(save),
}) as unknown as Api & { saveProviderKey: ReturnType<typeof vi.fn>; providers: ReturnType<typeof vi.fn> };
const open = async (api: Api, onSignedOut = () => undefined) => {
  render(<ProvidersSection api={api} onSignedOut={onSignedOut} />);
  fireEvent.click(await screen.findByTestId("deepseek-key-open"));
  const field = screen.getByTestId("deepseek-key") as HTMLInputElement;
  fireEvent.change(field, { target: { value: ` ${KEY} ` } });
  return field;
};

describe("DeepSeek key box", () => {
  it("shows the hint and one button, and no key field until opened", async () => {
    render(<ProvidersSection api={mk(async () => undefined)} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-hint-deepseek")).toHaveTextContent("orcie provider signin deepseek");
    expect(screen.queryByTestId("deepseek-key")).toBeNull();
  });
  it("sends the pasted key once to the deepseek route, clears the field, and the key is nowhere on the page after", async () => {
    const api = mk(async () => undefined);
    const field = await open(api);
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledTimes(1));
    expect(api.saveProviderKey).toHaveBeenCalledWith("deepseek", ` ${KEY} `);
    expect(field.value).toBe("");
    await waitFor(() => expect(screen.queryByTestId("deepseek-key-card")).toBeNull());
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(api.providers.mock.calls.length).toBeGreaterThan(1); // the list is reloaded after saving
  });
  it("a refused key says what is wrong, the field is empty anyway, and the key is not on the page", async () => {
    const field = await open(mk(async () => { throw new ApiError(400, "token_invalid"); }));
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    expect(await screen.findByTestId("deepseek-key-error")).toHaveTextContent("doesn't look like a DeepSeek key");
    expect(field.value).toBe("");
    expect(document.body.innerHTML).not.toContain(KEY);
  });
  it("over the plain-http home network the box says to use https or the computer itself", async () => {
    await open(mk(async () => { throw new ApiError(403, "needs_encrypted_connection"); }));
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    expect(await screen.findByTestId("deepseek-key-error")).toHaveTextContent("isn't encrypted");
  });
  it("any other failure says to try again", async () => {
    await open(mk(async () => { throw new ApiError(500); }));
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    expect(await screen.findByTestId("deepseek-key-error")).toHaveTextContent("Try again");
  });
  it("a signed-out session goes to sign-in, and the field is empty", async () => {
    const out = vi.fn();
    const field = await open(mk(async () => { throw new SignedOutError(); }), out);
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    await waitFor(() => expect(out).toHaveBeenCalledTimes(1));
    expect(field.value).toBe("");
  });
  it("Cancel empties the field and closes the card", async () => {
    const field = await open(mk(async () => undefined));
    fireEvent.click(screen.getByTestId("deepseek-key-cancel"));
    expect(field.value).toBe("");
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
  });
  it("Escape in the field empties it and closes the card", async () => {
    const field = await open(mk(async () => undefined));
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe("");
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
  });
  it("signing out over the plain-http home network says why and where to go, not a bare refusal", async () => {
    const api = {
      providers: vi.fn(async () => [{ id: "deepseek", label: "deepseek", signedIn: true, kind: "key" }]),
      signOutProvider: vi.fn(async () => { throw new ApiError(403, "lan_owner_power"); }),
    } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-state-deepseek")).toHaveTextContent("Signed in");
    fireEvent.click(screen.getByTestId("provider-signout-deepseek"));
    fireEvent.click(await screen.findByTestId("provider-signout-confirm-deepseek"));
    expect(await screen.findByTestId("providers-note")).toHaveTextContent("This can't be done over the home-network address");
  });
  it("in Chinese: the button, the hint and each refusal are in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const api = mk(async () => { throw new ApiError(400, "token_invalid"); });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("deepseek-key-open")).toHaveTextContent("添加你的 DeepSeek 密钥");
    expect(screen.getByTestId("provider-hint-deepseek")).toHaveTextContent("使用你自己的 DeepSeek 密钥");
    fireEvent.click(screen.getByTestId("deepseek-key-open"));
    fireEvent.change(screen.getByTestId("deepseek-key"), { target: { value: KEY } });
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    expect(await screen.findByTestId("deepseek-key-error")).toHaveTextContent("这不像是 DeepSeek 密钥");
  });
});
