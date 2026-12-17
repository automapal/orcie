// The bundle gate's rule: an npm package may be inside the server bundle only if THIRD_PARTY_NOTICES has a "## name version"
// heading for it, and the version is the one in the package's own package.json (a bump must update the notice).
// Returns the input paths that fail. readVersion(dir) gets the package folder, e.g. "node_modules/qrcode-generator".
export function unlistedPackages(inputs, notices, readVersion) {
  const listed = new Map([...notices.matchAll(/^## (\S+) (\S+)$/gm)].map((m) => [m[1], m[2]]));
  return inputs.filter((p) => {
    if (!p.includes("node_modules/")) return false;
    const i = p.lastIndexOf("node_modules/"), parts = p.slice(i + 13).split("/");
    const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
    const dir = p.slice(0, i + 13) + name;
    let version; try { version = readVersion(dir); } catch { return true; }
    return listed.get(name) !== version;
  });
}
