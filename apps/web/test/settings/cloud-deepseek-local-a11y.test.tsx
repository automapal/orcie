// [automapal-orcie-fe-2] a11y pass on Settings → Cloud (Unlink confirm), DeepSeek key and the Local model card: confirms are alertdialogs
// that Escape closes with focus back on their opener, busy buttons stay focusable and act once, a refused field gets focus back, and
// each status line is in the page before its words change.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import { DeepSeekKey } from "../../src/DeepSeekKey";
import { LocalModelCard } from "../../src/LocalModelCard";
import { ApiError, type Api, type CloudStatus, type LocalEndpoint } from "../../src/api";
import { NAME_DOMAIN } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const p = new Promise<T>((r, j) => { resolve = r; reject = j; }); return { p, resolve, reject }; }
const focused = () => (document.activeElement as HTMLElement | null)?.dataset["testid"];

describe("Cloud: Unlink confirm", () => {
  const ACTIVE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: `https://ann.${NAME_DOMAIN}`, tunnel: "on" };
  const api = (disconnect: () => Promise<{ cloud: "deleted" }>) => ({ cloudStatus: vi.fn(async () => ACTIVE), cloudRegister: vi.fn(), cloudClaimName: vi.fn(), cloudDisconnect: vi.fn(disconnect) });

  for (const loc of ["en", "zh-CN"] as const) {
    it(`is an alertdialog described by its warning; Escape and Cancel close it and focus Unlink (${loc})`, async () => {
      act(() => setLocale(loc));
      render(<CloudSection api={api(async () => ({ cloud: "deleted" }))} onSignedOut={() => undefined} pollMs={0} />);
      fireEvent.click(await screen.findByTestId("cloud-disconnect"));
      const box = screen.getByTestId("cloud-disconnect-confirm");
      expect(box).toHaveAttribute("role", "alertdialog");
      expect(box).toHaveAccessibleName(/\S/);
      expect(box).toHaveAccessibleDescription(/\S/);
      fireEvent.keyDown(screen.getByTestId("cloud-disconnect-yes"), { key: "Escape" });
      expect(screen.queryByTestId("cloud-disconnect-confirm")).toBeNull();
      await waitFor(() => expect(focused()).toBe("cloud-disconnect"));
      fireEvent.click(screen.getByTestId("cloud-disconnect"));
      fireEvent.click(screen.getByTestId("cloud-disconnect-cancel"));
      expect(screen.queryByTestId("cloud-disconnect-confirm")).toBeNull();
      await waitFor(() => expect(focused()).toBe("cloud-disconnect"));
    });
  }

  it("a busy Unlink stays focusable, sends once, and Cancel and Escape wait for it", async () => {
    const d = deferred<{ cloud: "deleted" }>();
    const a = api(() => d.p);
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    const yes = screen.getByTestId("cloud-disconnect-yes");
    act(() => yes.focus());
    fireEvent.click(yes);
    await waitFor(() => expect(screen.getByTestId("cloud-disconnect-yes")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("cloud-disconnect-yes")).not.toBeDisabled();
    expect(screen.getByTestId("cloud-disconnect-cancel")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-cancel"));
    fireEvent.keyDown(screen.getByTestId("cloud-disconnect-yes"), { key: "Escape" });
    expect(a.cloudDisconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("cloud-disconnect-confirm")).toBeInTheDocument();
    await act(async () => { d.resolve({ cloud: "deleted" }); await d.p; });
  });
});

describe("Cloud: Claim name", () => {
  // [automapal-orcie-fe-2] The busy Claim button is only aria-disabled, so it keeps focus; a refusal still moves focus to the name.
  const NONE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "none" };
  for (const answer of ["refused", "error"] as const) {
    it(`${answer === "refused" ? "a refused" : "a failed"} claim sends focus from Claim back to the name field`, async () => {
      const d = deferred<{ state: "refused"; code: "name_taken" }>();
      const a = { cloudStatus: vi.fn(async () => NONE), cloudRegister: vi.fn(), cloudClaimName: vi.fn(() => d.p) };
      render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} />);
      fireEvent.change(await screen.findByTestId("cloud-name"), { target: { value: "ann" } });
      const claim = screen.getByTestId("cloud-name-claim");
      act(() => claim.focus());
      fireEvent.click(claim);
      await waitFor(() => expect(screen.getByTestId("cloud-name-claim")).toHaveAttribute("aria-disabled", "true"));
      expect(focused()).toBe("cloud-name-claim");
      await act(async () => {
        if (answer === "refused") d.resolve({ state: "refused", code: "name_taken" }); else d.reject(new ApiError(409, "name_taken"));
        await d.p.catch(() => undefined);
      });
      expect(await screen.findByTestId("cloud-error")).toHaveTextContent(/\S/);
      await waitFor(() => expect(focused()).toBe("cloud-name"));
    });
  }
});

describe("DeepSeek key card", () => {
  it("Escape from Save closes the card and focuses the open button; Escape in the field closes it once", async () => {
    const onSignedIn = vi.fn();
    render(<DeepSeekKey api={{ saveProviderKey: vi.fn() } as unknown as Api} onSignedIn={onSignedIn} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("deepseek-key-open"));
    fireEvent.keyDown(screen.getByTestId("deepseek-key-save"), { key: "Escape" });
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("deepseek-key-open"));
    fireEvent.click(screen.getByTestId("deepseek-key-open"));
    fireEvent.keyDown(screen.getByTestId("deepseek-key"), { key: "Escape" });
    expect(screen.queryByTestId("deepseek-key-card")).toBeNull();
    await waitFor(() => expect(focused()).toBe("deepseek-key-open"));
  });

  it("has a status line from the start that says Saving while the key is sent", async () => {
    const d = deferred<undefined>();
    render(<DeepSeekKey api={{ saveProviderKey: vi.fn(() => d.p) } as unknown as Api} onSignedIn={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("deepseek-key-open"));
    const status = screen.getByTestId("deepseek-key-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("deepseek-key"), { target: { value: "sk-" + "x".repeat(32) } });
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    await waitFor(() => expect(screen.getByTestId("deepseek-key-status")).toHaveTextContent(/\S/));
    fireEvent.keyDown(screen.getByTestId("deepseek-key-save"), { key: "Escape" });
    expect(screen.getByTestId("deepseek-key-card")).toBeInTheDocument(); // busy: Escape waits
    await act(async () => { d.resolve(undefined); await d.p; });
  });
});

describe("Local model card", () => {
  const ep = (id: string, label: string): LocalEndpoint =>
    ({ id, label, baseUrl: "http://10.0.0.5:8000", hasKey: false, models: ["qwen"], toolsOk: { qwen: true }, lastCheck: "2026-12-20T10:00:00Z" });
  const fakeApi = (list: LocalEndpoint[], add: () => Promise<undefined> = async () => undefined) => ({
    localEndpoints: vi.fn(async () => [...list]), addLocalEndpoint: vi.fn(add), checkLocalEndpoint: vi.fn(async () => undefined),
    signOutProviderAccount: vi.fn(async () => undefined), editLocalEndpoint: vi.fn(async () => undefined) });
  const mount = (a: ReturnType<typeof fakeApi>) => render(<LocalModelCard api={a as unknown as Api} rev={0} onSignedOut={vi.fn()} onChanged={vi.fn()} note={vi.fn()} />);

  it("says Loading in a status line until the list comes, then empties it", async () => {
    const d = deferred<LocalEndpoint[]>();
    const a = { ...fakeApi([]), localEndpoints: vi.fn(() => d.p) };
    mount(a);
    expect(screen.getByTestId("local-loading")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("local-loading")).toHaveTextContent(/\S/);
    await act(async () => { d.resolve([]); await d.p; });
    expect(screen.getByTestId("local-loading")).toHaveTextContent("");
    expect(screen.getByTestId("local-loading")).toHaveClass("sr-only");
  });

  it("a refused label or address gets focus back; Escape and Cancel close the form and focus Add", async () => {
    mount(fakeApi([ep("acct_a", "Office")]));
    fireEvent.click(await screen.findByTestId("local-add"));
    fireEvent.change(screen.getByTestId("local-add-label"), { target: { value: "Office" } });
    act(() => screen.getByTestId("local-add-save").focus());
    fireEvent.click(screen.getByTestId("local-add-save"));
    expect(screen.getByTestId("local-add-error")).toBeInTheDocument();
    await waitFor(() => expect(focused()).toBe("local-add-label"));
    fireEvent.change(screen.getByTestId("local-add-label"), { target: { value: "Home" } });
    fireEvent.click(screen.getByTestId("local-add-save"));
    await waitFor(() => expect(focused()).toBe("local-add-url"));
    fireEvent.keyDown(screen.getByTestId("local-add-url"), { key: "Escape" });
    expect(screen.queryByTestId("local-add-form")).toBeNull();
    await waitFor(() => expect(focused()).toBe("local-add"));
    fireEvent.click(screen.getByTestId("local-add"));
    fireEvent.click(screen.getByTestId("local-add-cancel"));
    expect(screen.queryByTestId("local-add-form")).toBeNull();
    await waitFor(() => expect(focused()).toBe("local-add"));
  });

  it("a busy Add stays focusable and sends once; the server's refusal focuses the address; success focuses Add", async () => {
    let d = deferred<undefined>();
    const a = fakeApi([], () => d.p);
    mount(a);
    fireEvent.click(await screen.findByTestId("local-add"));
    expect(screen.getByTestId("local-add-probing")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("local-add-probing")).toHaveTextContent("");
    fireEvent.change(screen.getByTestId("local-add-label"), { target: { value: "Home" } });
    fireEvent.change(screen.getByTestId("local-add-url"), { target: { value: "http://10.0.0.9:8000" } });
    act(() => screen.getByTestId("local-add-save").focus());
    fireEvent.click(screen.getByTestId("local-add-save"));
    await waitFor(() => expect(screen.getByTestId("local-add-save")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("local-add-save")).not.toBeDisabled();
    expect(screen.getByTestId("local-add-save")).toHaveFocus();
    expect(screen.getByTestId("local-add-probing")).toHaveTextContent(/\S/);
    fireEvent.click(screen.getByTestId("local-add-save"));
    fireEvent.click(screen.getByTestId("local-add-cancel"));
    fireEvent.keyDown(screen.getByTestId("local-add-save"), { key: "Escape" });
    expect(a.addLocalEndpoint).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("local-add-form")).toBeInTheDocument();
    await act(async () => { d.reject(new ApiError(400, "local_unreachable")); await d.p.catch(() => undefined); });
    await waitFor(() => expect(focused()).toBe("local-add-url"));
    d = deferred<undefined>();
    fireEvent.click(screen.getByTestId("local-add-save"));
    await act(async () => { d.resolve(undefined); await d.p; });
    expect(screen.queryByTestId("local-add-form")).toBeNull();
    await waitFor(() => expect(focused()).toBe("local-add"));
  });

  it("a refused edit label gets focus back; a busy edit's Cancel waits; Remove's Cancel has a test id and focuses Remove", async () => {
    const d = deferred<undefined>();
    const a = { ...fakeApi([ep("acct_a", "Office"), ep("acct_b", "Lab")]), editLocalEndpoint: vi.fn(() => d.p) };
    mount(a);
    fireEvent.click(await screen.findByTestId("local-edit-acct_a"));
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "lab" } });
    act(() => screen.getByTestId("local-edit-save-acct_a").focus());
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    await waitFor(() => expect(focused()).toBe("local-edit-label-acct_a"));
    fireEvent.change(screen.getByTestId("local-edit-label-acct_a"), { target: { value: "Office 2" } });
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    await waitFor(() => expect(screen.getByTestId("local-edit-save-acct_a")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("local-edit-probing-acct_a")).toHaveTextContent(/\S/);
    fireEvent.click(screen.getByTestId("local-edit-save-acct_a"));
    fireEvent.click(screen.getByTestId("local-edit-cancel-acct_a"));
    expect(a.editLocalEndpoint).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("local-edit-form-acct_a")).toBeInTheDocument();
    await act(async () => { d.resolve(undefined); await d.p; });
    await waitFor(() => expect(screen.queryByTestId("local-edit-form-acct_a")).toBeNull());
    fireEvent.click(screen.getByTestId("local-remove-acct_b"));
    fireEvent.click(screen.getByTestId("local-remove-cancel-acct_b"));
    expect(screen.queryByTestId("local-remove-ask-acct_b")).toBeNull();
    await waitFor(() => expect(focused()).toBe("local-remove-acct_b"));
  });
});
