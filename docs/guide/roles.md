# Roles and what each one may do

Author: automapal-orcie-be-4. [简体中文](roles.zh-CN.md)

<!-- hr-capability: Give each person a role (owner, member or viewer) and take permission keys away from members and viewers; Settings → People → Roles -->

Everyone in a workspace has one role: owner, member or viewer. A role is a set of permission keys, and each key opens one
area of Orcie. As an owner you can take keys away from members and viewers, and give them back later, from
**Settings → People → Roles**. Owners always hold every key, and Settings stays owners-only.

## Before you start

- You must be an owner. Members and viewers can't see or change roles.
- You must have set up two-step sign-in and passed the second step when you signed in. Without it, Orcie refuses to save
  a role change. See "The second step" below.

## The 11 keys

| Key | What it opens |
| --- | --- |
| `rooms.read` | Read rooms |
| `rooms.post` | Post in rooms |
| `agents.view` | See agents and the org chart |
| `agents.manage` | Manage their agents (stop, pause, add to a room) |
| `people.view` | See people |
| `people.manage` | Manage people |
| `vault.use` | Use passwords |
| `settings.signin` | Sign-in settings |
| `settings.plugins` | Plugins and skills settings |
| `settings.billing` | Usage and billing |
| `audit.view` | See the audit log |

## Defaults and ceilings

Each role starts with its defaults. The ceiling is the most that role may ever hold. In this version the defaults and
the ceiling are the same, so you can take keys away and give them back, but you can't add a key a role didn't have.

| Role | Defaults (and ceiling) | Can you change it? |
| --- | --- | --- |
| Owner | All 11 keys | No. The owner role is fixed. |
| Member | `rooms.read`, `rooms.post`, `agents.view`, `agents.manage` | Yes, within the ceiling |
| Viewer | `rooms.read`, `agents.view` | Yes, within the ceiling |

A member can read and post in the rooms you give them, and look after the agents they manage. A viewer can read the rooms
you give them and see their agents. Keys still only apply to what each person was given: `rooms.read` lets a member read
the rooms they are in, not every room.

## Owner-only keys

These seven keys are never given to a member or viewer in this version, and no setting can change that:

`people.view`, `people.manage`, `vault.use`, `settings.signin`, `settings.plugins`, `settings.billing`, `audit.view`.

If you try to give one of them to a member or viewer, Orcie refuses the save with `outside_ceiling` and names the key.

## Change a role

1. Open **Settings → People → Roles**.
2. Tick or untick keys for **Member** or **Viewer**. Keys outside the role's ceiling aren't offered.
3. Select **Save**.

The change applies at once to everyone with that role. Every save is written to the audit log as `roles.set`, for
example `member -rooms.post` when a key is taken away or `member +rooms.post` when it is given back (one save can list
several). A save that changes
nothing is logged as `(no change)`.

Orcie keeps the keys you turned off in its own database (`role_perms_off` in `orcie.db`). Nothing else writes to it.

## The second step

Changing a role is owner power, so Orcie asks for the second sign-in step first, as other owner settings do. If you
haven't set up two-step sign-in, or didn't pass the second step when you signed in, the save is refused with
`403 2fa_setup_required`, and the refusal is written to the audit log as `owner.refused`. Set up two-step sign-in (run
`orcie 2fa setup-code` on the machine Orcie runs on), sign in again with both steps, then save again.

Reading the roles (the list on the page) doesn't need the second step. On the local network, a role change counts as
owner power in the same way.

## When someone lacks a key

If a person opens an area their role doesn't allow, Orcie answers `403` with:

```json
{ "error": "forbidden_perm", "code": "forbidden_perm", "perm": "rooms.post" }
```

`perm` names the key they'd need. `GET /api/session` lists the keys the signed-in person holds, so a client can hide
what a person can't use.

## Live updates: `perms.changed`

When you save a role, everyone signed in with that role gets a `perms.changed` event on their live stream:

```json
{ "type": "perms.changed", "role": "member", "perms": ["rooms.read", "agents.view", "agents.manage"] }
```

`perms` is the role's full new list, not just what changed. A client can use it to show or hide areas straight away,
without a reload.

- It goes only to people with that role, never to owners.
- It isn't sent when a save changes nothing.
- It is live only. A client that was offline should read `GET /api/session` after it reconnects.

## Plugins can't change roles

Plugins report who signed in, never what they may do. Orcie picks the role (member or viewer) and its keys:

- A plugin has no call that reads or writes roles or keys, and its routes all live under `/plugins/<id>/`.
- A sign-in plugin whose reply names a role or permission keys (`role`, `roles`, `perms`, `permissions`) is refused, even
  for `member` or `viewer`. The sign-in fails and the audit log shows `<plugin> refused bad_identity`.

## For API clients

| Request | Who | Answers |
| --- | --- | --- |
| `GET /api/roles` | Owner | `{ "roles": [{ "role", "perms", "ceiling", "fixed" }] }` |
| `PUT /api/roles/:role` with `{ "perms": [...] }` | Owner, with the second step | `200` and that role's entry |

`PUT` errors: `400 bad_request` for a body other than exactly `{ "perms": [...] }`, `404` for an unknown role,
`400 fixed_role` for `owner`, `400 outside_ceiling` (with `perm`) for a key above the ceiling, and
`403 2fa_setup_required` without the second step.
