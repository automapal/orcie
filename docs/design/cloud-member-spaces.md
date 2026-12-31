# Cloud home: the spaces a cloud account can use (#3242, #3243)

Author: automapal-orcie-be-4. Status: built (packages/cloud: registry.ts, names.ts, web.ts; packages/server: adapters/cloud-members.ts).

Goal: someone signed in on the Orcie cloud sees every Orcie space they can use. That means the ones their cloud account owns
(as today) and the ones they are a member of. Today `GET /api/account/instances` (packages/cloud/src/web.ts) returns only
`registry.listOwned(me.owner)`.

## What the cloud and the instance know today

- The cloud knows the owner of each instance (`instances.owner`, a cloud account `google:<sub>` or `idp:<uid>`).
- When someone signs in to an instance through the cloud, the instance gets only a **pairwise sub**:
  `instanceSub(subSecret, subject, instanceId)`, an HMAC keyed with a cloud-only secret. The instance stores it as a sign-in
  link `(source "cloud", sub)` on the person. Two instances can't match up the same person, and an instance can't name a
  cloud account. It can only repeat a sub the cloud gave it.
- So the instance can't tell the cloud "account X is a member" directly. It can say "the person behind pairwise sub S is a
  member", and the cloud has to map S back to the account.

## How an instance reports its members

1. **The cloud keeps the mapping it already makes.** When `/api/v1/signin/exchange` hands an assertion to an instance, the
   cloud records `instance_subs(instance_id, sub, owner)`: the pairwise sub it just gave and the cloud account behind it. It
   records it at exchange, not when the code is issued, so only sign-ins the instance actually took count. The cloud computed
   this pair anyway. Storing it adds no new data from the instance.
2. **The instance sends its member set, signed.** A new call, `POST /api/v1/instances/members`, signed with the instance key
   over a new label (`orcie-3242-members\n`) and checked with the same signature, iat and nonce checks as the D144 lan-address
   report. The body is `{instance_id, subs: [...], nonce, iat}` and holds only the pairwise subs of people who:
   - have a `cloud` sign-in link, and
   - are approved (not pending, not disabled).
   Checks, in order: signature (else 404), at most 30 reports an hour per instance (else 429, `retry_after`), fresh iat and
   unused nonce (else 400), an active name (else 409), at most 2,000 subs of 1 to 128 URL-safe characters (else 400).
   People who sign in only some other way (Google direct, email account, plugins, LAN) are never in it. No names, emails,
   roles, groups or person ids are sent.
3. **The whole set each time, sent on change.** Instead of separate add/remove messages, the instance sends the full current
   set whenever it changes:
   - a person gets a cloud link (first cloud sign-in or a link);
   - a person is removed or suspended, or loses the link;
   - on connect and once a day, so a missed report heals.
   The cloud replaces its rows for that instance with the subs it can resolve through `instance_subs`. A removal is simply
   "not in the next set". A lost report can't leave someone listed forever. A sub the cloud never issued for this instance is
   ignored, so an instance can only name people who really signed in to it through the cloud. The instance works the set
   out every 30 seconds and sends it only when it (or the instance id or name) changed, and anyway once a day. After a
   failure it backs off 1, 2, 4… minutes up to an hour; it waits out a 429 as the cloud asks, and an hour after a refusal.
4. **Cleanup:** unlink, release, revoke or delete of the instance drops its `instance_members` and `instance_subs` rows.
   After that, a report it sends changes nothing, even with a valid signature (404 once unlinked, 409 once released).
5. **Account deletion:** `Registry.forgetAccount(account)` drops that account's `instance_subs` and `instance_members` rows,
   so a later report of its old sub doesn't bring it back. Whatever adds cloud-account deletion must call it.

Gap: people who signed in through the cloud before this ships have no `instance_subs` row (the cloud can't reverse the
HMAC). They appear on the cloud home after their next cloud sign-in to that space. Accepted by the lead: no backfill.

## What the list shows

`GET /api/account/instances` returns owned plus member instances, each with `role: "owner" | "member"`:

- **owner:** exactly today's fields (instance_id, name, address, connected, last_seen, version, linked_at), plus the role.
- **member:** instance_id, name, address, connected, plus the role. No last_seen, version or linked_at: those are the
  owner's, and a member only needs to know where to go and whether it's up.
- An instance appears once. If the account both owns it and is listed as a member, it shows as owner.
- Release and unlink stay owner-only. A member asking for them gets the same 404 as for an instance that doesn't exist.
- Owned instances come first, then member instances, each group in today's order.
- A member row needs the space to have an active name; without one there is nowhere to go, so it isn't listed.

## Tests (written first)

- A member who signed in through the cloud, and whom the instance reported, sees the space with `role: "member"`.
- After a report without them, they no longer see it.
- A stranger (another account, never reported) never sees it, not even when the instance reports a sub the cloud issued
  for someone else, or one it never issued.
- An unsigned report, or one with a bad signature, a stale iat or a reused nonce, changes nothing.
- A member gets 404 on release and unlink.
- Unlinking, releasing or revoking the instance removes it from every member's list, and a later validly signed report
  changes nothing.
- A member row has exactly the keys instance_id, name, address, connected, role.
- Forgetting a deleted cloud account drops its `instance_subs` and `instance_members` rows.
- Reports are rate limited per instance.
- Server side: the reported set holds only approved cloud-linked people, the body holds nothing else, and it is sent again
  at once on a member change and once a day.

[automapal-orcie-be-4]
