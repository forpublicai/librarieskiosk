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
export ADMIN_PASSWORD=test-admin PATRON_PASSWORD=test-patron USE_R2_PERSISTENCE=false
export NANOGPT_API_KEY=local-test NANOGPT_API_KEY_POTTSBORO_TX=local-branch NEXT_TELEMETRY_DISABLED=1
export PORT=$(port)
# Home sign-in: Pottsboro offers both ways, Salem City only kiosk accounts. e2e/home.pw.ts runs the card server.
export SIP2_PORT=$(port) HOME_ACCESS_ENABLED=true CARD_HASH_SECRET=local-only-card-key
export HOME_SIGNIN_POTTSBORO_TX=card,account HOME_SIGNIN_SALEM_CITY_UT=account
export CARD_SYSTEM_POTTSBORO_TX="{\"type\":\"sip2\",\"host\":\"127.0.0.1\",\"port\":$SIP2_PORT,\"tls\":false,\"username\":\"publicai\",\"password\":\"local\"}"
npm run db:deploy
# The seed command prints test credentials on stdout.
npm run db:seed >/dev/null
npm run build
npx playwright test "$@"
