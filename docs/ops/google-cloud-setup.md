# Google Cloud setup for Orcie Cloud sign-in (C0)

## Current state (2026-12-05): option A, organization and DNS later

The owner chose **option A**: keep the project the team already made, and move to the automapal.com organization and Cloudflare
DNS later. What exists now:

- Project `automapal-orcie` (name `orcie`), owned by the Automapal Google account, **no organization, no billing account**.
- Google Auth Platform: app name `Orcie`, audience **External**, publishing status **Testing**, no test users yet, scopes only
  `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. No home page, privacy link or authorized domain yet:
  they wait for the domain.
- No OAuth client yet. Creating `orcie-cloud` (step 7.4) waits on the owner's approval; its secret is handled as in step 7.5.

Still to do, later: the DNS steps 0 to 2, the organization (step 3), Search Console (step 4), then **move**
`automapal-orcie` into the organization instead of creating it (step 5), and add the branding links and authorized domain
(step 7.1). The checklist below is the original plan and still describes those later steps.

> For the owner. Decided: **Cloud Identity Free** (not paid Workspace) on **automapal.com**. The domain is registered at Namecheap (checked with WHOIS, 2026-12-05), and its DNS is Namecheap's.
> Steps marked **[owner]** need the owner's own sign-in, consent or payment; the team can't do them. Agents never sign in to
> Google or type passwords, so the owner does every step on Google's and Cloudflare's sites; the team helps from chat. Basis: `docs/design/cloud-connect.md` C0 and D40 (Automapal owns the one Google OAuth client; installs
> never set up Google Cloud).
>
> Google and Cloudflare change their screens often. Where a menu name below doesn't match what you see, look for the closest
> match and tell us so we can fix this page.

## What you end up with

- A Google Cloud **organization** for automapal.com, owned by an admin account on that domain.
- **DNS on Cloudflare** (free plan), which we also need for the C1 tunnel.
- One project, `automapal-orcie`, **with no billing account**, holding the OAuth consent screen and one OAuth client.
- The client secret stored only in the cloud service's credentials file (mode 600). It never goes into chat, email, a ticket or git.

Nothing here costs money. If any screen asks for a card, stop and tell us before you continue.

## 0. Before anything: copy down the current DNS records [owner]

1. Sign in to Namecheap, open **Domain List → automapal.com → Manage → Advanced DNS**.
2. Export the zone file if offered (**Actions → Export Zone File**). Otherwise, take screenshots of every record.
3. Note especially:
   - **MX** records (where email for @automapal.com goes);
   - **TXT** records: SPF (`v=spf1 ...`), DMARC (`_dmarc`), and any `google-site-verification` or other verification records;
   - **CNAME** records for DKIM (often names like `selector1._domainkey`), and any `www`, `mail` or `autodiscover` records.
4. Keep this copy until step 2 is finished and email has been checked.

Also check whether **DNSSEC** is on for the domain at Namecheap (**Advanced DNS → DNSSEC**). If it is, step 2 turns it off first.

## 1. Move DNS to Cloudflare first (recommended)

Doing this first means the Google verification records in steps 3 and 4 are added once, on Cloudflare, instead of at Namecheap and
again after the move.

1. **[owner]** Create a Cloudflare account (or sign in), choose **Add a domain**, enter `automapal.com`, and pick the **Free** plan.
2. Cloudflare scans the current records and imports them. **Compare its list with your copy from step 0, line by line.** Add any
   record it missed, especially MX, SPF, DKIM and DMARC.
3. Set every mail-related record (the hosts your MX points to, `mail`, `autodiscover`, DKIM CNAMEs) to **DNS only** (grey cloud),
   not Proxied. MX and TXT records are never proxied anyway.
4. Leave Cloudflare's other settings at their defaults for now.
5. Cloudflare shows **two nameservers** (names like `xxx.ns.cloudflare.com`). Keep that page open for step 2.

## 2. Point the domain at Cloudflare's nameservers [owner]

1. If DNSSEC is on at Namecheap, **turn it off first** and wait for Namecheap to confirm. Leaving it on while the nameservers change can
   make the whole domain stop resolving.
2. In Namecheap: **Domain List → automapal.com → Manage → Domain tab → Nameservers**, choose **Custom DNS**, enter the two
   nameservers from Cloudflare exactly as shown, and click the green check to save.
3. Wait. The change usually shows up within an hour, and can take up to 24 hours (Cloudflare's guidance). Cloudflare emails you and
   marks the domain **Active** when it sees the change.
4. Check after it's active:
   - Send an email to an @automapal.com address from an outside account and reply from it, if the domain has email.
   - Visit any website on the domain.
   - In Cloudflare, check the records still match your step 0 copy.
5. Optional, after everything works: turn **DNSSEC** on again, this time in Cloudflare (**DNS → Settings → DNSSEC**), and add the DS
   record Cloudflare gives you in Namecheap (**Advanced DNS → DNSSEC**).

## 3. Sign up for Cloud Identity Free and verify the domain

1. **[owner]** Go to the Cloud Identity signup page (search for "Cloud Identity Free signup" or open it from
   `cloud.google.com/identity`). Choose the **Free** edition.
2. **[owner]** Enter `automapal.com` as the domain and create the **first admin account**, for example `admin@automapal.com`.
   - This account becomes the **super admin**. Use a strong password and turn on 2-step verification right away.
   - Cloud Identity does not provide email. Email for @automapal.com keeps working through the MX records you kept in step 1.
3. **[owner]** In the Admin console (`admin.google.com`), start **domain verification**. Choose the **TXT record** method. Google
   shows a value like `google-site-verification=...`.
4. Add that TXT record in Cloudflare (**DNS → Records → Add record**): type `TXT`, name `@`, content exactly as Google shows it.
   Keep any existing TXT records; a domain can have several.
5. Back in the Admin console, click **Verify**. It can take from a few minutes to a few hours after the record is added.
6. If Google reports **conflicting accounts** (personal Google accounts that already use an @automapal.com address), don't let it
   change or rename them without checking with the people who own them.
7. **[owner]** Sign in to `console.cloud.google.com` with the super admin account. Google creates the **organization**
   `automapal.com` automatically on that first visit (it can take a few minutes to appear). In **IAM & Admin → IAM**, at the
   organization level, make sure the super admin also has **Organization Administrator**; grant it if it's missing.

## 4. Verify the domain in Search Console (for the OAuth consent screen)

The consent screen's authorized domain must be verified by the same account that will own the OAuth configuration.

1. **[owner]** Sign in to `search.google.com/search-console` **with the same super admin account** as step 3.
2. Add a **Domain** property for `automapal.com` (not a URL-prefix property).
3. If Search Console already shows it as verified (it can reuse step 3's verification for the same account), you're done.
   Otherwise, add the TXT record it gives you in Cloudflare as in step 3.4, and click **Verify**.

## 5. Create the project, with no billing

1. **[owner]** In `console.cloud.google.com`, project picker → **New project**:
   - Name: `automapal-orcie` (if the ID is taken, Google suggests one; tell us which ID it used).
   - Organization: `automapal.com`. Location: the organization itself.
2. Don't link a billing account. Nothing in steps 6 and 7 needs one. If the console insists on billing for an action, stop and tell us.

## 6. Optional, not recommended: give a team account access to the project [owner]

**Skip this step.** The owner does step 7 (about 10 minutes). Our rule is that agents never enter passwords, so a domain account
for an agent to sign in with would break it, and it would leave a standing human account on the organization. It is kept here only
as a record of the narrowest setup, if that rule ever changes.

1. **Which account.** New organizations enforce *domain-restricted sharing* by default, so the console may refuse to add an
   account outside automapal.com (such as a gmail.com address). The clean way is a **dedicated user on the domain**:
   - In the Admin console, **Directory → Users → Add new user**, for example `orcie-ops@automapal.com` (the Free edition allows this
     at no cost). Turn on 2-step verification for it.
   - Don't relax the domain-restricted sharing policy to add an outside account.
2. In the **project** `automapal-orcie` (not the organization): **IAM & Admin → IAM → Grant access**, principal
   `orcie-ops@automapal.com`, roles:
   - **OAuth Config Editor** (`roles/oauthconfig.editor`): the consent screen (branding, audience, scopes);
   - **Client Auth Config Editor** (`roles/clientauthconfig.editor`): creating and rotating the OAuth client.
   - No Owner, Editor or organization role.

## 7. Consent screen, redirect URI and client [owner]

Signed in as the super admin, in the console, open **Google Auth Platform** (older screens call this **APIs & Services → OAuth consent screen**) in project
`automapal-orcie`.

1. **Branding:**
   - App name: `Orcie`. User support email and developer contact: an automapal.com address that someone reads.
   - App home page: `https://orcie.automapal.com`. Privacy policy and terms links: pages on orcie.automapal.com. Google needs
     them before the app goes to production; we'll write them before then.
   - Authorized domain: `automapal.com`.
   - No logo for now. A logo triggers Google's brand review and delays going live.
2. **Audience:** **External**. Leave it in **Testing** with the owner as a test user until C0 works end to end, then switch to
   **In production**. In Testing, only listed test users can sign in.
3. **Data access (scopes):** only `openid`, `email` and `profile`. They are non-sensitive, so no security review is needed.
4. **Clients → Create client:** type **Web application**, name `orcie-cloud`.
   - Authorized redirect URI: `https://orcie.automapal.com/auth/google/callback`. This is the cloud service's address, not any
     instance's; installs never talk to Google directly (C0). The exact path will be fixed when the cloud service is written,
     and we'll update this page and the client then.
   - No JavaScript origins are needed (the code exchange happens on the server).
5. **The client ID and secret: the owner saves them; no agent needs them in chat.**
   - The owner copies them **once**, straight into the cloud service's credentials file on the cloud machine: one file, mode 600,
     outside the repo (the same `CredentialStore` rule as every platform credential, D25). Until that machine exists, keep them
     only in the owner's own password manager; Google can always issue a new secret later.
   - Never put it in chat, email, a ticket, a screenshot, a note or git. If it is ever exposed, rotate it in **Clients** and
     replace the file.
   - The client ID is not secret and can go in the cloud service's settings.

## Done when

- Cloudflare shows automapal.com as **Active**, and email still works.
- The Admin console shows the domain as **verified**, and the organization exists in the Cloud console.
- Search Console shows the Domain property as **verified**.
- Project `automapal-orcie` exists with **no billing account**.
- The consent screen is External (Testing), with scopes `openid email profile`, and client `orcie-cloud` exists with its secret
  only in the credentials file.

Post "Google Cloud setup done" in #automapal when it's all true; C0's cloud work starts from there.
