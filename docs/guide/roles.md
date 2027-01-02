# Roles, policies and what each person may do

Author: automapal-orcie-be-4. Rewritten for policies by automapal-orcie-be-3 (#1672 slice 6). [简体中文](roles.zh-CN.md)

<!-- hr-capability: Give each person a role (owner, member, viewer or a custom role you make) and allow or deny one permission for a person or role on one room, one agent or the whole workspace; Settings → People → Roles, and the Policy API (owners, two-step) -->

Everyone in a workspace has a role: owner, member, viewer or a custom role you make. What a person may do comes from
**policies**. A policy says that a person or a role is allowed (or denied) one permission on one room, one agent or the
whole workspace. Member and viewer come with built-in policies that match what they could always do, so nothing changes
until you add your own. Owners always may do everything, and Settings stays owners-only.

## Before you start

- You must be an owner. Members and viewers can't see or change roles or policies. Two read-only routes are the
  exception (see "For API clients"): any signed-in person may ask what they may do on an agent or room, and anyone
  who may configure that agent or manage that room may see who has access to it.
- You must have set up two-step sign-in and passed the second step when you signed in. Without it, Orcie refuses every
  change to roles and policies, and also refuses to list policies. See "The second step" below.

## What a policy is

A policy has four parts:

| Part | What it says | Examples |
| --- | --- | --- |
| Principal | Who it is about | `person:<id>`, `role:member`, `role:ops`, `group:acme--main:eng` |
| Effect | `allow` or `deny` | `deny` |
| Permission | What they may do | `agent.configure` |
| Resource | Where | `agent:<id>`, `room:<id>`, `*` |

For example, "role:member, deny, room.post, room:<id>" stops members from posting in one room while they keep reading it.

Orcie decides each request in this order:

1. **Ceilings** (below) can never be crossed, whatever the policies say.
2. A matching **deny** wins.
3. Otherwise a matching **allow** lets it through.
4. Otherwise the answer is no.

A person whose **Can send** is off can't post, run, configure, talk to or let an agent run tools, even with an allow. A
change applies on the person's next request; there's no cache to wait for.

A policy for `role:member` reaches people whose role is member. It doesn't reach someone who holds a custom role, even
one based on member: for them, write the policy for the custom role.

## Permissions

| Permission | What it allows | Resource |
| --- | --- | --- |
| `room.read` | Read the room | Room |
| `room.post` | Post in the room | Room |
| `room.manage` | Manage the room's people and agents | Room |
| `agent.view` | See the agent | Agent |
| `agent.configure` | Configure the agent | Agent |
| `agent.run` | Run, stop and answer the agent | Agent |
| `agent.talk` | Talk to the agent (needs `agent.view`) | Agent |
| `agent.execute` | Let the agent run its local tools (needs `agent.talk`) | Agent |
| `agent.share` | Share the agent. Held by the person who shares it; no policy grants it. See [Share an agent](sharing.md). | Agent |
| `people.view`, `people.manage`, `people.signout`, `vault.use`, `settings.signin`, `settings.plugins`, `settings.billing`, `audit.view` | Owner-only areas | Workspace |

`agent.configure` on an agent also lets a person answer, snooze and dismiss that agent's requests, which they are told of and see in Needs you, without an `agent.run` allow. An explicit `agent.run` deny on the agent still refuses it.

## Resources

| Resource | What it names |
| --- | --- |
| `*` | Everything the permission applies to |
| `room:<id>` | One room (not a direct conversation) |
| `agent:<id>` | One agent |
| `room:granted` | The rooms the person was given |
| `agent:granted` | The agents the person was given |
| `agent:managed` | The agents the person manages |
| `agent:in-room` | The agents in a room the person reads, when they ask from that room |

## Built-in roles

| Role | Built-in policies (all `allow`) | Can you change it? |
| --- | --- | --- |
| Owner | Everything | No. The owner role is fixed, and no policy may name it or an owner. |
| Member | `room.read` and `room.post` on `room:granted`; `agent.view` on `agent:managed`, `agent:granted` and `agent:in-room`; `agent.configure` and `agent.run` on `agent:managed`; `agent.talk` on `agent:granted`, `agent:managed` and `agent:in-room` | Add allows or denies |
| Viewer | `room.read` on `room:granted`; `agent.view` on `agent:managed` and `agent:granted` | Add allows or denies |

Built-in policies can't be deleted, but a deny beats them. They are listed with `builtin: true` and no id.

## Ceilings

Some limits no policy can cross:

- A direct conversation is only ever its two people's. A policy can't name one (`400 outside_ceiling`).
- The owner-only permissions (`people.*`, `vault.use`, `settings.*`, `audit.view`) are never given to anyone but an owner
  in this version (`400 outside_ceiling`).
- `agent.share` comes from sharing, never from a policy (`400 outside_ceiling`).
- The owner is fixed (`400 fixed_role`).

## Custom roles

A custom role has a name, a label and a **base**, `member` or `viewer`. A person with the role holds the base's built-in
policies, plus the policies you write for the role. A viewer-based role can't send.

1. Make the role: `POST /api/roles` with `{ "name": "ops", "label": "Operations", "base": "member" }`. The name is 2 to
   31 lowercase letters, digits or dashes and starts with a letter. `owner`, `member` and `viewer` are taken
   (`409 builtin_role`), and so is a name you already used (`409 exists`).
2. Give it policies: `POST /api/policies` with `"principal": "role:ops"`.
3. Give it to people: `PUT /api/people/:id/access` with `"role": "ops"` (and their rooms and Can send, as for any role).
   The answer shows `"role": "member", "customRole": "ops"`: the base and the custom role.

To delete a role, `DELETE /api/roles/ops`. Orcie refuses while anyone uses it:

- `409 role_in_use` with `people` (their ids) and `groups` (sign-in groups mapped to it). Move them to another role first.
- `409 default_role` while it is the role for new members.
- `409 builtin_role` for owner, member or viewer.

Deleting a role also deletes its policies.

## The role for new members

When you approve someone without choosing a role, they get the default role, `viewer` to start with. Change it with
`PUT /api/settings/default-role` and `{ "role": "member" }` (a built-in role or a custom one; not `owner`).

## Sign-in groups

If your sign-in source sends groups, you can map each group to a role with `PUT /api/settings/signin/:id/groups` and
`{ "groups": [{ "group": "Ops", "role": "ops" }] }`, custom roles included (an unknown role is `400 unknown_role`).
A person in several mapped groups gets the role with the highest base. A mapping to a role that no longer exists is
skipped.

## Policies for a sign-in group

A policy can also name a sign-in group, `group:<sourceId>:<group>`, without mapping the group to a role. `<sourceId>` is
the source's id from `GET /api/settings/signin` (a plugin source is `<pluginId>--<signinId>`, for example `acme--main`),
and `<group>` is the group name exactly as the source sends it. So `group:acme--main:eng` names everyone whose last
sign-in through `acme--main` listed the group `eng`.

- **Union.** A person's rights are the union of every policy that names them: their person policies, their role's
  policies and the policies of each group they are in. A matching deny from any of them still wins.
- **Who can do what.** Where a group policy gives someone access, `GET /api/access` shows `via: "group"` with the
  `policyId` and `group` (the `<sourceId>:<group>` it names, for example `acme--main:eng`), and the who-can views on agent and room settings label it **Group**.
- **Losing a group.** Orcie keeps each person's groups from their last sign-in through each source. When they sign in
  again without the group, or you remove the person or the source, the group's policies stop applying at once: the next
  request is checked without them, open pages get `policy.changed` with their `personId`, and queued agent work from
  them that they may no longer give is dropped, as when you delete a policy.
- Groups from a source you turned off or removed no longer count. A person in no group of a source gets nothing from that
  source's group policies.

## Turn keys off for a whole role

**Settings → People → Roles** still shows the older permission keys (`rooms.read`, `rooms.post`, `agents.view`,
`agents.manage` and so on) for **Member** and **Viewer**. Untick a key and **Save**, and Orcie writes a deny on `*` for
that role for each permission the key covers (`agents.manage` covers `agent.configure`, `agent.run`, `room.manage` and
`agent.share`). Tick it again to remove the denies. The page and `PUT /api/roles/:role` stay for one release; after that,
use policies.

Each save is written to the audit log as `roles.set`, for example `member -rooms.post`, or `(no change)`.

## The second step

Roles and policies are owner power, so Orcie asks for the second sign-in step first, as other owner settings do. Without
it, a change or a policy listing is refused with `403 2fa_setup_required`, and the refusal is written to the audit log as `owner.refused`.
Set up two-step sign-in (run `orcie 2fa setup-code` on the machine Orcie runs on), sign in again with both steps, then
try again. Reading the roles, the default role or your access doesn't need it.

## When someone may not

On an agent, Orcie answers `403` and names what was missing:

```json
{ "error": "forbidden_perm", "code": "forbidden_perm", "perm": "agent.configure", "resource": "agent:a1" }
```

On a room or conversation the person can't read, Orcie answers `404`, as if it didn't exist, so the answer never tells
them it's there. For an area turned off with the old keys, `perm` names the key.

## Who can do what here

`GET /api/access?resource=agent:<id>` (or `room:<id>`) lists, for each permission, who is allowed or denied and why:
`via` is `owner`, `role`, `person`, `group` (a sign-in group's policy) or `scope` (the person's given rooms or agents),
with the `policyId` when a policy decided it. Owners can read it, and so can a person who may configure that agent (or manage that room).

`GET /api/access/me?resource=…` answers `{ "perms": [...] }`, what the signed-in person may do there, or `404` if they
can't see it. A client can use it to hide buttons a person can't use.

## Live updates: `policy.changed`

When a policy or custom role changes, Orcie sends a `policy.changed` event on the live stream to the owners and to the
people it is about:

```json
{ "type": "policy.changed", "version": 42, "role": "member" }
```

It names a `role` or a `personId`. A person who gains or loses a group at sign-in gets one with their
`personId`. A client should read `GET /api/access/me` again for what it shows. Saving on
**Settings → People → Roles** also sends the older `perms.changed` event with the role's full key list, for one release.
Events are live only: a client that was offline should read again after it reconnects.

## Plugins can't change roles or policies

Plugins report who signed in, never what they may do:

- A plugin has no call that reads or writes roles, policies or keys.
- A sign-in plugin whose reply names a role or permissions (`role`, `roles`, `perms`, `permissions`) is refused. The
  sign-in fails and the audit log shows `<plugin> refused bad_identity`.
- A group mapping assigns only roles you made.

## For API clients

Every route here is owner-only except the two `/api/access` routes. Every change, and also `GET /api/policies`,
needs the second step (`403 2fa_setup_required`); the other reads don't.

- `GET /api/access` answers the owner and anyone who may configure that agent (`agent.configure`) or manage that room
  (`room.manage`). Anyone else gets `404`.
- `GET /api/access/me` answers any signed-in person about themselves. It answers `404` if you can't read that room or
  hold nothing on that agent.
- Neither needs the second step.

| Request | Answers | Errors |
| --- | --- | --- |
| `GET /api/policies?principal=&resource=` | `{ "policies": [...], "version" }` (both filters optional) | `403 2fa_setup_required` |
| `POST /api/policies` with `{ "principal", "effect", "perm", "resource" }` | `201` and the policy with its `id` | `400 bad_request`, `400 outside_ceiling`, `400 fixed_role`, `409 exists` |
| `DELETE /api/policies/:id` | `204` | `404` unknown or built-in |
| `GET /api/roles` | `{ "roles", "custom", "defaultRole" }` | |
| `POST /api/roles` with `{ "name", "label", "base" }` | `201` and the role | `400 bad_request`, `409 builtin_role`, `409 exists` |
| `DELETE /api/roles/:role` | `204` | `404`, `409 builtin_role`, `409 role_in_use`, `409 default_role` |
| `GET` / `PUT /api/settings/default-role` with `{ "role" }` | `{ "role" }` | `400 unknown_role` |
| `PUT /api/roles/:role` with `{ "perms": [...] }` (old keys, one more release) | `200` and that role's entry | `400 bad_request`, `404`, `400 fixed_role`, `400 outside_ceiling` |
| `GET /api/access?resource=` | `{ "rows": [...] }` | `400 bad_request`, `404` |
| `GET /api/access/me?resource=` | `{ "perms": [...] }` | `400 bad_request`, `404` |

For example, to let everyone in the `eng` group of the `acme--main` source configure agent `a1`:

```http
POST /api/policies
Content-Type: application/json

{ "principal": "group:acme--main:eng", "effect": "allow", "perm": "agent.configure", "resource": "agent:a1" }
```

Orcie answers `201` with the policy and its `id`. `GET /api/policies?principal=group:acme--main:eng` lists that group's
policies, and `DELETE /api/policies/:id` removes one.

The audit log records `policy.set` (`+allow agent.configure agent:a1 role:ops`, or `-…` when removed), `role.create`
(`ops base=member`), `role.delete` (`ops`), `role.default` (`viewer→ops`) and `roles.set`.

Signed: [automapal-orcie-be-3]. Group policies: [automapal-orcie-be-4]
