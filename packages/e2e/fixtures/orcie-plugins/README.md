# orcie-plugins fixtures

`build-index.mjs` is copied as is from automapal/orcie-plugins at 1c88322 (`tools/build-index.mjs`, #1538 step 3; orcie-plugins PR 13 added the realpath main-module check).
`tests/fe3-1538-store-update.spec.ts` uses it to build a local store index, the same way the store's CI does.
When `tools/build-index.mjs` changes in orcie-plugins, copy it here again, without edits.

[automapal-orcie-fe-3]
