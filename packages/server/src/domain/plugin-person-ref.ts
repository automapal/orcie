// #1440 slice 2: the `personRef` a plugin gets instead of a person id (docs/design/plugin-host.md §4) [automapal-orcie-be].
// An HMAC of the plugin id, the install id and the person id under a server key: stable for one install of one plugin, useless to
// another plugin, and useless to a later install that takes the same id (a new install id).
import { createHmac, randomBytes } from "node:crypto";

/** 16 random bytes, made at the first install and kept across updates; Remove and install again makes a new one. */
export const newPluginInstallId = (): string => randomBytes(16).toString("base64url");

/** base64url, 43 characters. Each field is length-prefixed, so no choice of ids can make two different triples collide. */
export function pluginPersonRef(serverKey: Uint8Array, pluginId: string, installId: string, personId: string): string {
  if (serverKey.length < 32) throw new Error("the personRef key must be at least 32 bytes");
  const h = createHmac("sha256", serverKey);
  h.update("orcie-plugin-person-ref/v1\n");
  for (const f of [pluginId, installId, personId]) h.update(`${Buffer.byteLength(f)}:${f}\n`);
  return h.digest("base64url");
}
