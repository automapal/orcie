# Example sign-in plugin

A template for a plugin that lets people sign in to Orcie with an outside identity provider
([d1632-signin-plugins.md](../../../design/d1632-signin-plugins.md)). It names no vendor: it speaks a plain
authorization-code flow to a made-up provider at `https://idp.example.test`.

- `signin.begin {id, state, redirect}` returns the provider's sign-in URL. Its host must be in `net`.
- `signin.complete {id, query}` swaps the one-time `code` for `{sub, tenant?, email?, name?, groups?}`.

The manifest asks for `people: ["link"]`; without that grant Orcie refuses the sign-in. Orcie does the rest: it finds the person by `(source, tenant, sub)` only (never by email), and lets a stranger in by the
source's join policy, which the owner sets in Settings → Sign-in:

| Policy | A stranger who signs in |
| --- | --- |
| `invite` (the default) | is refused unless they came through an invite link |
| `pending` | asks to join; the owner sees a card |
| `auto` | joins as `member` or `viewer` (never owner), up to 20 a day; after that, asks to join |

To make it yours, change `authorizeUrl`, `exchange` and `net` for your provider. `EXAMPLE_IDP_TOKEN_URL` only exists so
the tests can point the plugin at a local stand-in provider; Orcie never sets it.

[automapal-orcie-be-4]
