# orcie.automapal.com (the website)

- **What:** one static page, `site/index.html`. No build, no scripts, no trackers.
- **D74:** the live site moves to the VM with the cloud (`docs/ops/cloud-vm.md`, "The cloud's own host"); the Pages
  project below stays deployed as the fallback.
- **Where:** Cloudflare Pages, project `orcie-site` in the automapal Cloudflare account (free plan, certificate included).
  Live at https://orcie.automapal.com, also at https://orcie-site.pages.dev.
- **DNS:** one record the owner added on 2026-12-06: `orcie` CNAME `orcie-site.pages.dev`, proxied. Nothing else in the
  zone was changed.
- **Deploy (commander, on the Mac):** the owner approved a Wrangler sign-in limited to account:read, user:read, pages:write
  and zone:read (no DNS or Workers rights). Deploy from main, never from a working tree:
  ```sh
  rm -rf /tmp/site && mkdir /tmp/site && git show origin/main:site/index.html > /tmp/site/index.html
  npx -y wrangler@3 pages deploy /tmp/site --project-name orcie-site --branch main --commit-dirty=true
  ```
  Wrangler 4 routes Pages deploys through Workers, which that sign-in does not allow; v3 uses the Pages API directly.
- **Content rules (owner, 2026-12-05):** English only for now; install marked "coming soon" while the repositories are
  private; no price or licence claim until the owner decides.
