// #1672 slice 5 web part 2 (d1672 §8) [automapal-orcie-fe-2]: the verbs the signed-in person holds on one agent or room
// (GET /api/access/me), read again when a policy changes. undefined while loading, with no resource, or when the server
// could not answer (an older server): callers then fall back to the session's role gates. [] when it is not theirs.
import { useEffect, useState } from "react";
import { SignedOutError, type Api } from "./api";
import type { Permission } from "./contract";

export function useAccessMe(api: Api, resource: string | undefined, policyVersion: number, onSignedOut: () => void): readonly Permission[] | undefined {
  const [got, setGot] = useState<{ resource: string; perms: readonly Permission[] | undefined } | undefined>(undefined);
  useEffect(() => {
    if (!resource) return;
    let live = true;
    Promise.resolve().then(() => api.accessMe(resource))
      .then((perms) => { if (live) setGot({ resource, perms }); })
      .catch((e: unknown) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setGot({ resource, perms: undefined }); });
    return () => { live = false; };
  }, [api, resource, policyVersion, onSignedOut]);
  // A read for another resource is not this one's answer.
  return resource && got?.resource === resource ? got.perms : undefined;
}

/** Whether a control shows: the verb when /api/access/me answered, else the session's gate. */
export function holds(perms: readonly Permission[] | undefined, perm: Permission, fallback: boolean): boolean {
  return perms ? perms.includes(perm) : fallback;
}
