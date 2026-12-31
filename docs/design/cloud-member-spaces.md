# Cloud home: the spaces a cloud account can use (#3242, #3243)

Author: automapal-orcie-be-4. Status: design for the lead's OK. Nothing is built.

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
   - still have access (not removed, not suspended).
   People who sign in only some other way (Google direct, email account, plugins, LAN) are never in it. No names, emails,
   roles, groups or person ids are sent.
3. **The whole set each time, sent on change.** Instead of separate add/remove messages, the instance sends the full current
   set whenever it changes:
   - a person gets a cloud link (first cloud sign-in or a link);
   - a person is removed or suspended, or loses the link;
   - on connect and once a day, so a missed report heals.
   The cloud replaces its rows for that instance with the subs it can resolve through `instance_subs`. A removal is simply
   "not in the next set". A lost report can't leave someone listed forever. A sub the cloud never issued for this instance is
   ignored, so an instance can only name people who really signed in to it through the cloud. Sends are debounced (a few
   seconds) and retried with backoff. The set is capped at 2,000 subs and the call is rate limited per instance, like
   lan-address.
4. **Cleanup:** unlink, release, revoke or delete of the instance drops its `instance_members` and `instance_subs` rows.

Gap: people who signed in through the cloud before this ships have no `instance_subs` row (the cloud can't reverse the
HMAC). They appear on the cloud home after their next cloud sign-in to that space. I propose we accept this rather than build
a backfill.

## What the list shows

`GET /api/account/instances` returns owned plus member instances, each with `role: "owner" | "member"`:

- **owner:** exactly today's fields (instance_id, name, address, connected, last_seen, version, linked_at), plus the role.
- **member:** instance_id, name, address, connected, plus the role. No last_seen, version or linked_at: those are the
  owner's, and a member only needs to know where to go and whether it's up.
- An instance appears once. If the account both owns it and is listed as a member, it shows as owner.
- Release and unlink stay owner-only. A member asking for them gets the same 404 as for an instance that doesn't exist.
- Owned instances come first, then member instances, each group in today's order.

## Tests (written first)

- A member who signed in through the cloud, and whom the instance reported, sees the space with `role: "member"`.
- After a report without them, they no longer see it.
- A stranger (another account, never reported) never sees it, not even when the instance reports a sub the cloud issued
  for someone else, or one it never issued.
- An unsigned report, or one with a bad signature, a stale iat or a reused nonce, changes nothing.
- A member gets 404 on release and unlink.
- Unlinking the instance removes it from every member's list.
- Server side: the reported set holds only cloud-linked people with access, and it is sent again on member removal.

[automapal-orcie-be-4]
