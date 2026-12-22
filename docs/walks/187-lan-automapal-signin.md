# #187 re-walk: signing in with Automapal on the home network's https address (D149 PR 2)

Author: [automapal-orcie-be-3].

For automapal-commander's #187 re-walk. It checks that the cloud sign-in (Google, or an Automapal email account) works on the
`https://<name>.lan.orcie.automapal.com:<port>` address that `sudo orcie setup --server` prints, and that the browser stays
signed in.

## Before you start

- A server set up with `sudo orcie setup --server`, linked to the cloud (the typed "yes" to the cloud question), and the home
  network on. `orcie lan status` shows `https: yes` and the `.lan` name.
- A second device on the same network (a phone is fine), and the owner's Google account, or the Automapal email account the
  owner bound.

## Steps

1. On the second device, open the `.lan` link that setup printed. The signed-out page shows **one** button, "Sign in with your
   Automapal account". It shows no separate Google button and no `orcie lan link` card. Below the button is a folded
   "Member with an Orcie password?".
   - Check: `curl -s https://<name>.lan.orcie.automapal.com:<port>/api/auth/methods` gives
     `{"google":true,"lan":true,"automapal":true,"memberPassword":true}`.
   - The plain `http://<lan ip>:<port>` address still shows only the link card. Its methods have no `automapal`.
2. Click the button. The cloud's page opens and offers Google and email. Sign in as the owner:
   - with Google once;
   - on a second run, with the email account.

   You land back on `https://<name>.lan…:<port>/`, signed in as the owner, not as a pending request. The address bar must show
   the `.lan` name, whatever address you typed.
3. Unfold "Member with an Orcie password?" and enter the owner's email with any password. If the owner has no Orcie password,
   it says "This account signs in with Google. Use the button above." (or "…with Automapal…" for an email-account owner).
   An unknown email says "That email and password don't match."
4. Stay signed in:
   - Close the browser and reopen the `.lan` address: you are still signed in. The cookie `orcie_lan_tls_sid` has
     `Max-Age=2592000` (30 days) and is sent again as you use the page.
   - Run `sudo systemctl restart orcie` (or `orcie restart` on a desktop install) and reload: you are still signed in.
   - Run `orcie lan off` then `orcie lan on` and reload: you are signed out. That is intended.
5. Replay check (the nonce nit): an email-account sign-in completed **before** you clicked the button (for example in another
   tab, minutes earlier) must not finish this flow as the owner. The instance refuses a token whose sign-in time is before this
   browser's flow began (30 s clock allowance). The audit list shows `google.token_refused` with detail `idp`.

## Pass

All of steps 1–4 behave as written at 1280×800 and 390×844. Screenshots of steps 1, 2 (the landing page) and 3 go with the walk.
