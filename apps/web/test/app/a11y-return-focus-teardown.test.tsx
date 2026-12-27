// #232 [automapal-orcie-fe-4]: useReturnFocus puts focus back a tick after the dialog unmounts. When the page is gone by then
// (vitest tearing down jsdom after a test's last unmount), that timer used to throw "document is not defined" from
// modalFocus.ts as an unhandled error in web CI. It now does nothing when there is no document.
import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReturnFocus } from "../../src/modalFocus";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function Dialog() {
  useReturnFocus();
  return <div role="dialog" aria-modal="true"><button type="button">close</button></div>;
}

it("the return-focus timer does not touch document after it is gone", () => {
  vi.useFakeTimers();
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const view = render(<Dialog />);
  view.unmount();
  vi.stubGlobal("document", undefined);
  expect(() => vi.runOnlyPendingTimers()).not.toThrow();
  vi.unstubAllGlobals();
  opener.remove();
});
