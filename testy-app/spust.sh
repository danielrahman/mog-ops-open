#!/bin/sh
# Jednotkové testy knihoven aplikace (app/lib) v Bunu, mimo build Exactu.
# app/lib čte ../spec a nativní modul @exact/background-transfer, který mimo telefon
# neexistuje. Skript proto složí dočasnou složku: kopii app/lib, odkaz na spec,
# náhradu modulu a testy. Nic v projektu nemění.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/lib" "$tmp/chat" "$tmp/node_modules/@exact/background-transfer"
cp "$root"/app/lib/*.ts "$tmp/lib/"
cp "$root"/app/chat/*.ts "$tmp/chat/"
ln -s "$root/spec" "$tmp/spec"
cp "$root/testy-app/stub/background-transfer.js" "$tmp/node_modules/@exact/background-transfer/index.js"
printf '{ "name": "@exact/background-transfer", "type": "module", "main": "index.js" }\n' \
  > "$tmp/node_modules/@exact/background-transfer/package.json"
cp "$root"/testy-app/*.test.ts "$tmp/"
bun="$root/.tools/bun/node_modules/@oven/bun-darwin-aarch64/bin/bun"
[ -x "$bun" ] || bun=bun
cd "$tmp" && MOG_ROOT="$root" "$bun" test "$@"
