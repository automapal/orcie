// D67: the function the sidecar runs in an isolated world of the open page to put a vault login into its sign-in form. Kept in
// its own file so it can be tested against a page without starting the browser. It returns ok or an error code, never a value.
export const FILL_FN = `function (want, account, secret) {
  if (location.origin !== want) return { error: "origin_mismatch" };
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) && !e.disabled && !e.readOnly;
  const pw = Array.from(document.querySelectorAll("input[type=password]")).find(vis) || null;
  const scope = pw && pw.form ? pw.form : document;
  const texts = Array.from(scope.querySelectorAll("input")).filter((e) => vis(e) && ["text", "email", "tel"].includes(e.type));
  const before = pw ? texts.filter((e) => e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) : texts;
  const user = before.length ? before[before.length - 1] : null;
  if (!pw && !user) return { error: "no_field" };
  const forms = new Set([pw && pw.form, user && user.form].filter(Boolean));
  for (const f of forms) {
    const targets = [f.getAttribute("action") || location.href, ...Array.from(f.querySelectorAll("[formaction]")).map((b) => b.getAttribute("formaction") || location.href)];
    for (const t of targets) { let o; try { o = new URL(t, document.baseURI).origin; } catch { return { error: "form_mismatch" }; } if (o !== want) return { error: "form_mismatch" }; }
  }
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const put = (el, v) => { set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  if (user && account && user.value !== account) put(user, account);
  if (pw && secret) put(pw, secret);
  return { ok: true, password: !!pw, account: !!user };
}`;
