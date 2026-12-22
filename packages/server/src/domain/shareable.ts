// D119: per-agent "Don't add to shared rooms" (the C4 rooms shared between Orcies, both ways). The one check every path that
// could put an agent of ours into a shared room calls, so a later path can't skip it (lead, 8ef1a971):
//   - owner adds to a room of ours that is shared (POST /api/rooms/:id/members; members can't add agents, the route is owner only);
//   - a room of ours becoming shared (POST /api/conversations/:id/peers): every agent in it;
//   - a room shared with us (POST /api/conversations/:id/mirror/agents), which is also how this side accepts a share;
//   - agent tools: HR's create_room only makes new rooms, never shared, so it can't place an agent in one; sharing that room later
//     goes through the share check above.

// #229 security pass [automapal-orcie-be-3]: a connected agent sends what it reads to a third-party service that only our owner agreed
// to (consent per conversation). A shared room carries the other Orcie's people's messages, who never agreed, so a connected agent is
// never shareable, whatever its switch says (the same reason C3's shared agents leave it out, noBox).

export interface ShareableAgent { readonly name: string; readonly noSharedRooms?: boolean; readonly providerId?: string }
export type ShareCheck = { readonly ok: true } | { readonly ok: false; readonly code: "agent_not_shareable" | "connected_not_shareable"; readonly agent: string };

/** May these agents of ours be in a shared room? The first one set to "Don't add to shared rooms" answers no, by name. */
export function agentShareable(agentIds: readonly string[], agent: (id: string) => ShareableAgent | undefined): ShareCheck {
  for (const id of agentIds) {
    const a = agent(id);
    if (a?.providerId === "connected") return { ok: false, code: "connected_not_shareable", agent: a.name };
    if (a?.noSharedRooms === true) return { ok: false, code: "agent_not_shareable", agent: a.name };
  }
  return { ok: true };
}
