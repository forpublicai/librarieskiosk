#!/usr/bin/env bash
set -euo pipefail

# A private cluster for this run only. Never migrate or seed a developer database.
work=$(mktemp -d)
cleanup() {
    if [[ -f "$work/db/postmaster.pid" ]]; then
        pg_ctl -D "$work/db" -m fast -w stop || exit 2
    fi
    rm -rf "$work" || exit 2
}
trap cleanup EXIT
port() {
    node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })'
}
dbport=$(port)
password=$(node -p "require('crypto').randomUUID()")
initdb -D "$work/db" -U kiosk --auth-local=trust --auth-host=scram-sha-256 --pwfile=<(echo "$password") -E UTF8 --locale=C >/dev/null
pg_ctl -D "$work/db" -l "$work/postgres.log" -o "-h 127.0.0.1 -k $work -p $dbport" -w start
export DATABASE_URL="postgresql://kiosk:$password@127.0.0.1:$dbport/postgres"
export JWT_SECRET=local-only-test-session-signing-key KIOSK_ACCESS_TOKEN=local-test-device
export SEED_TARGET=test SEED_TEST_PATRON=true PATRON_PASSWORD=test-patron USE_R2_PERSISTENCE=false
export SUPER_ADMIN_PASSWORD=test-superadmin ADMIN_PASSWORD_POTTSBORO_TX=test-admin
for slug in SALEM_CITY_UT TREMONTON_UT SUSSEX_COUNTY_NJ OSTERVILLE_MA SALT_LAKE_CITY_UT \
    GRAPEVINE_TX ADAMS_PUBLIC_LIBRARY_IN JESSAMINE_COUNTY_KY FORT_WORTH_TX; do
    export "ADMIN_PASSWORD_${slug}=test-${slug}"
done
export NANOGPT_API_KEY=local-test NANOGPT_API_KEY_POTTSBORO_TX=local-branch NEXT_TELEMETRY_DISABLED=1
export KIOSK_LIBRARY_TOKENS='{"pottsboro_tx":"local-branch-device"}'
export PORT=$(port)
export UNCONFIGURED_PORT=$(port)
npm run db:deploy
node e2e/seed.mjs
npm run db:seed
npm run build
npx playwright test "$@"
