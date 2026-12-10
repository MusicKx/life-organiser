#!/usr/bin/env bash
# Run before each commit that changes the app: sets a new build number everywhere.
# The build number is the commit count after this commit, so it always goes up.
set -euo pipefail
cd "$(dirname "$0")/.."
N=$(( $(git rev-list --count HEAD) + 1 ))
D=$(date +%Y-%m-%d)
printf 'export const BUILD = %s;\nexport const BUILD_DATE = "%s";\n' "$N" "$D" > version.js
printf '{ "build": %s, "date": "%s" }\n' "$N" "$D" > version.json
sed -i -E "s/^const CACHE = \"[^\"]*\";/const CACHE = \"lo-b$N\";/" sw.js
sed -i -E "s/^const SCRIPT_BUILD = [0-9]+;/const SCRIPT_BUILD = $N;/" scriptable/LifeOrganiser.js
echo "Build $N ($D)"
