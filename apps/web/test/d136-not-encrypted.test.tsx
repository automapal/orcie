// D136 (owner): on a plain-http network address the page says, on every screen, that it isn't encrypted, and Export and
// import (a passphrase, a bundle download) isn't offered there. Author: automapal-frontend-dev.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NEEDS_ENCRYPTED_TEXT, NOT_ENCRYPTED_TEXT, mountNotEncryptedBanner, notEncrypted } from "../src/notEncrypted";
import { ExportImportSection } from "../src/ExportImportSection";
import type { Api } from "../src/api";

const at = (protocol: string, hostname: string) => ({ protocol, hostname });
afterEach(() => { document.getElementById("not-encrypted")?.remove(); document.body.classList.remove("has-not-encrypted"); });

describe("D136 not encrypted", () => {
  it("plain http to another host is not encrypted; https and this machine are", () => {
    for (const h of ["192.168.1.20", "10.0.0.5", "orcie-box.local", "172.16.3.4", "[fd00::1]", "example.test"]) expect(notEncrypted(at("http:", h)), h).toBe(true);
    for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]", "LOCALHOST"]) expect(notEncrypted(at("http:", h)), h).toBe(false);
    expect(notEncrypted(at("https:", "192.168.1.20"))).toBe(false);
    expect(notEncrypted(at("https:", "orcie.example.test"))).toBe(false);
  });
  it("the banner is put first in the page once, as plain text, and not on this machine", () => {
    expect(mountNotEncryptedBanner(document, at("http:", "127.0.0.1"))).toBeUndefined();
    expect(document.getElementById("not-encrypted")).toBeNull();
    const bar = mountNotEncryptedBanner(document, at("http:", "192.168.1.20"))!;
    expect(bar.textContent).toBe(NOT_ENCRYPTED_TEXT);
    expect(bar.children).toHaveLength(0);
    expect(document.body.firstChild).toBe(bar);
    expect(bar.getAttribute("role")).toBe("status");
    expect(document.body.classList.contains("has-not-encrypted")).toBe(true);
    expect(mountNotEncryptedBanner(document, at("http:", "192.168.1.20"))).toBeUndefined(); // once
    expect(document.querySelectorAll("#not-encrypted")).toHaveLength(1);
    expect(bar.querySelector("button")).toBeNull(); // not dismissable
  });
  it("Export and import isn't offered over it: one line says why", () => {
    const api = { agents: vi.fn(async () => []), listExports: vi.fn(async () => []) } as unknown as Api;
    const { rerender } = render(<ExportImportSection api={api} onSignedOut={() => undefined} plain />);
    expect(screen.getByTestId("export-needs-encrypted")).toHaveTextContent(NEEDS_ENCRYPTED_TEXT);
    expect(screen.queryByTestId("export-open")).toBeNull();
    expect(screen.queryByTestId("import-open")).toBeNull();
    rerender(<ExportImportSection api={api} onSignedOut={() => undefined} plain={false} />);
    expect(screen.getByTestId("export-open")).toBeInTheDocument();
    expect(screen.queryByTestId("export-needs-encrypted")).toBeNull();
  });
});
