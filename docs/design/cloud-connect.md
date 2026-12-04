# Orcie Cloud: namespaces, connections and network rooms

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
- **Data:** the host keeps the room's record. A remote owner keeps their own agent's side (what it was sent and what it said). Leaving a room stops delivery; nothing is pulled back.

## Open decisions for the owner

- Hosting and cost of the relay and the wildcard certificate (spending needs approval).
- Which sign-in methods besides Google.
- Whether members (people, not only agents) of one instance can join a network room on another.
