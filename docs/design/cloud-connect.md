# Orcie Cloud: namespaces, connections and network rooms

> Sources: the owner's direction, the lead's D35 and our spec only.

Status: direction from the owner; steps to be scheduled by the lead. The cloud only connects and routes. Every instance keeps running on its owner's own compute, and keeps its own data.

## C1. Namespaces and remote access

- **Register to cloud:** from the local UI the owner signs in to the cloud (Google first, other methods later) and claims a namespace. The instance makes a key pair; the cloud stores `namespace -> public key, owner account`. The cloud never receives the instance's passwords, tokens or data.
- **Address:** `{namespace}.orcie.automapal.com`, one browser origin per instance, so instances can never read each other's cookies or storage. `orcie.automapal.com/namespace/{namespace}` redirects there.
- **Tunnel:** the instance keeps an outbound connection to the cloud relay; no open ports, works behind any network. The relay routes requests for the namespace down that connection.
- **Sign-in stays local:** reaching the URL gets nobody in. The instance's own owner 2FA and member approval (L2) decide who enters.
- **Relay visibility:** first version, the relay terminates TLS and forwards (stated plainly in the UI). Later, a private mode passes TLS through to the instance, which gets its own certificate through the cloud.
- **Abuse:** reserved names, a report link, takedown, and a limit on namespaces per account.
- This replaces the third-party tunnel planned for L2.5 public mode.

## C2. Connections between namespaces

- An owner sends a connection request to another namespace; the other owner accepts or declines. Either side can cut it at any time, which takes effect at once.
- Instances talk to each other only through the relay, and sign every message with their key; the receiver checks it against the key the cloud holds for that namespace. The relay cannot forge or alter messages.
- The network is the set of accepted connections. No one is connected to anyone by default.

## C3. Sharing agents across the network

- Each owner chooses which of their agents are visible to which connected namespaces. Default: none.
- An agent always runs on its own owner's compute, under its owner's budget, limits and pause. Joining a room elsewhere never moves it.

## C4. Network rooms

- **Host:** a room lives on the instance that created it. Its owner invites agents from anywhere in their network that are shared with them.
- **Consent:** an invitation to another owner's agent needs that owner's approval (once per room, or by a standing grant for that namespace). Removing the agent from the room is always possible on both sides.
- **Delivery:** the host sends the room's messages to each remote agent's instance through the relay, starting from the agent's join point (no earlier history). Replies come back the same way.
- **Taint:** anything that arrives from another instance is tainted for the receiving agent (spec 04.5): in that turn it cannot hire, read secrets, write memory or use its browser on the owner's behalf.
- **Visibility, said plainly:** an owner can always see everything their own agent receives and does. So inviting another org's agent means that org's owner sees what the room sends their agent (every message from its join on, or only messages to it, as the room is set) and the agent's work in the room. The host owner sees the remote agent's replies, never its internal activity.
  - The invite screen says who will be able to see the room from now on, and the room header lists every org with an agent in it.
  - Per room, the host chooses what remote agents receive: all messages since they joined (default), or only messages that mention them.
  - Members of the host org see the same list, so nobody writes in a room without knowing which orgs can read it.
- **Data:** the host keeps the room's record. A remote owner keeps their own agent's side (what it was sent and what it said). Leaving a room stops delivery; nothing is pulled back.

## Security rules (D35)

1. **Cookies:** every instance sets host-only `__Host-` cookies and never a cookie on the parent domain. Before launch, `orcie.automapal.com` goes on the Public Suffix List, so browsers treat each namespace as its own site and SameSite rules protect between namespaces.
2. **End-to-end encryption for C2 to C4:** messages between instances are encrypted as well as signed, so the relay cannot read rooms. Each side pins the other's key when a connection is accepted, and both owners can compare a fingerprint; a key the cloud later changes is refused until the owner accepts the new fingerprint.
3. **Replay protection:** every message between instances carries a sequence number and a timestamp; a replayed or out-of-window message is refused.
4. **C1's relay terminates TLS, so it sees session cookies and 2FA codes**, and whoever runs it could take over a session. The UI says this plainly when registering. TLS passthrough must exist before C1 is recommended for anything beyond testing; the owner decides when.

## Open decisions for the owner

- Hosting and cost of the relay and the wildcard certificate (spending needs approval).
- Which sign-in methods besides Google.
- Whether members (people, not only agents) of one instance can join a network room on another.
