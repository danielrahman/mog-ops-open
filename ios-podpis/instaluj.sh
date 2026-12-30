#!/bin/zsh
# Nainstaluje MOG OPS do iPhonu s tvým podpisem a s adresou tvého serveru. Bezplatný podpis (Personal Team) platí
# 7 dní, pak skript spusť znovu. Data v telefonu i na serveru zůstanou.
# Když máš na serveru hotovou mog ikonu, dá ji na plochu místo výchozí.
# iPhone musí být odemčený a připojený kabelem nebo ve stejné Wi-Fi jako Mac.
#
#   cp ios-podpis/nastaveni.example.env ios-podpis/nastaveni.env   a vyplň
#   ./ios-podpis/instaluj.sh
#   ./ios-podpis/instaluj.sh --zkontroluj    jen připraví manifest a ikonu, nic nesestaví
#
# Token serveru: proměnná MOG_TOKEN, jinak server/.dev.vars. Potřebuje ho jen stažení ikony, do aplikace se nevkládá.
set -euo pipefail
cd "${0:A:h}/.."
[[ -f ios-podpis/nastaveni.env ]] && source ios-podpis/nastaveni.env
for name in TEAM PHONE API_BASE_URL BUNDLE_ID; do
  [[ -n "${(P)name:-}" ]] || { print -u2 "Chybí $name. Vyplň ios-podpis/nastaveni.env podle nastaveni.example.env."; exit 1; }
done
API_BASE_URL=${API_BASE_URL%/}
[[ $BUNDLE_ID =~ '^[A-Za-z0-9.-]+$' ]] || { print -u2 "BUNDLE_ID smí mít jen písmena, číslice, tečky a pomlčky."; exit 1; }
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}

WORK=$(mktemp -d)
ICON=app/assets/icon/moje.png
cp app/app.json "$WORK/app.json"
trap 'cp "$WORK/app.json" app/app.json; rm -rf "$WORK" "$ICON"' EXIT
trap 'exit 130' INT TERM

# 1. Mog ikona ze serveru. Bez tokenu nebo bez hotové ikony zůstane výchozí.
if [[ -z "${MOG_TOKEN:-}" && -f server/.dev.vars ]]; then MOG_TOKEN=$(sed -n 's/^MOG_TOKEN=//p' server/.dev.vars); fi
fetch() { print -r -- "Authorization: Bearer $MOG_TOKEN" | curl -fsS --max-time 60 -H @- "$API_BASE_URL$1" -o "$2"; }
if [[ -n "${MOG_TOKEN:-}" ]] && fetch /v1/setup "$WORK/setup.json"; then
  ID=$(python3 -I -c 'import json,sys; i=json.load(open(sys.argv[1]))["icon"]; print(i["mediaId"] or "" if i["state"]=="ready" else "")' "$WORK/setup.json")
  if [[ -n "$ID" ]] && fetch "/v1/media/$ID" "$WORK/ikona"; then
    sips -s format png -z 1024 1024 "$WORK/ikona" --out "$ICON" >/dev/null
    print "Na ploše bude tvoje mog ikona."
  else
    print "Na serveru není hotová mog ikona, použiju výchozí."
  fi
else
  print "Ikonu ze serveru se nepodařilo načíst (chybí token, nebo server neodpovídá), použiju výchozí."
fi

# 2. Manifest dostane tvoje ID a ikonu. Po skončení se vrátí původní.
python3 -I - "$BUNDLE_ID" "$ICON" <<'PY'
import json, os, sys
path = "app/app.json"
m = json.load(open(path, encoding="utf8"))
m["id"] = m["app"]["id"] = sys.argv[1]
if os.path.exists(sys.argv[2]):
    m["icons"][0]["src"] = os.path.relpath(sys.argv[2], "app")
json.dump(m, open(path, "w", encoding="utf8"), ensure_ascii=False, indent=2)
PY
if [[ "${1:-}" == --zkontroluj ]]; then
  python3 -I -c 'import json; m=json.load(open("app/app.json")); print("ID:", m["app"]["id"]); print("Ikona:", m["icons"][0]["src"])'
  exit 0
fi

# 3. Xcode obnoví certifikát a profil pro tvoje ID. Podpisový projekt nic neinstaluje.
xcodebuild -project ios-podpis/Podpis.xcodeproj -scheme Podpis -configuration Debug \
  -destination "id=$PHONE" -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM="$TEAM" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" -derivedDataPath "$WORK/dd" -quiet build

# 4. Exact sestaví aplikaci a nainstaluje ji.
DEVELOPMENT_TEAM="$TEAM" API_BASE_URL="$API_BASE_URL" ./exact-local ios --device --phone "$PHONE" --release --json
