# @orcie/plugin-sdk

The checks an Orcie plugin package has to pass, in the same code the host runs: docs/design/plugin-host.md §2 (manifest),
§7 (package) and §8 (signatures). Slice 1 of #1440; the host side and the plugin runtime come in later slices.

## A package

A plugin is a tar file (gzipped or not) with `orcie-plugin.json` at its root and the `entry` file it names.

- Plain files and directories only. Links, devices, GNU long names and sparse files are refused, and so is any path that is
  absolute, holds `.` or `..` parts, or appears twice. Use any modern `tar` (ustar or pax).
- At most 10 000 files and 20 MiB unpacked; the uploaded file itself at most 36 MiB.
- `orcie-plugin.json` at most 64 KiB, UTF-8 JSON. Unknown fields are refused at every level, so every permission the
  plugin asks for is one of the fields below.

```json
{
  "id": "acme-chat",
  "name": "Acme Chat",
  "version": "1.0.0",
  "author": "Acme",
  "orcieApi": "^1",
  "entry": "dist/main.js",
  "runtime": "node20",
  "ports": { "notify": [{ "id": "dm", "label": "Acme DM", "link": true }] },
  "net": ["api.acme.example"],
  "secrets": [{ "name": "ACME_TOKEN", "label": "Bot token", "hosts": ["api.acme.example"] }]
}
```

- `id`: 2 to 32 characters of a-z and 0-9, single inner `-`, starting with a letter.
- `orcieApi`: `^1`, `^1.2`, `~1.2.0`, `1.x`, `1.2.3` and similar. No `>=`, `||` or prerelease ranges.
- `ports`: at least one `signin`, `notify` or `hooks` entry. A notify channel is `<id>--<port id>`, 32 characters at most.
- `net`: exact DNS names only. Each secret's `hosts` must be in `net`.

## Signatures

Signatures sit beside the package as `<file>.sig`, because they sign the package's SHA-256. They are optional:

| `.sig`                           | Badge        |
| -------------------------------- | ------------ |
| none                             | `unsigned`   |
| author signature                 | `unverified` |
| author + Orcie counter-signature | `verified`   |

A `.sig` that is malformed or doesn't match the package is refused. Once a plugin id has been installed signed, later
versions must be signed by the same author key.

```ts
import { checkPackage, encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";

const sig = signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey }); // Ed25519
await writeFile("acme-chat-1.0.0.tgz.sig", encodeSignatureFile(sig));

const r = checkPackage(bytes, { signature: sigBytes });
if (!r.ok) console.error(r.code, r.detail, r.problems);
```

[automapal-orcie-be]
