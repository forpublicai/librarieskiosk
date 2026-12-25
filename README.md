Repo for the [Public AI Libraries Project](https://publicai.network/libraries)!   

<hr width=500px>

<img width=500px src="assets/imgs/lib-logo.png"/>

## Prove a commit

From a clean checkout, run `./prove` as a non-root user with Bash, Node.js
22.13+, npm and PostgreSQL server tools (`initdb` and `pg_ctl`) on PATH.
Linux hosts also need the Playwright system dependencies for Chromium.
The command installs locked dependencies and the Chromium headless shell,
runs lint and unit tests, then runs all 12 browser tests on a production build.

The proof uses a temporary copy of Git HEAD and fresh PostgreSQL clusters.
It rebuilds with a deliberate gate fault in that copy and requires the
forged-cookie check to fail with HTTP 200 instead of 403. A timeout or startup
failure cannot satisfy this check. The final `TOTAL` line identifies the
commit and exit code (`0` proved, `1` failed check, `2` could not run).

Playwright drives Chromium through the real kiosk and API on loopback.
A local NanoGPT stub checks provider requests and serves fixtures including
a blue WebM clip and a one-second Ogg tone. No database credentials or API
keys are needed. Live NanoGPT, R2 storage and kiosk hardware are outside
this check.

## Focused browser tests

For local debugging, run the following in a clean worktree. This writes to
`.next` and keeps failure traces under `test-results/` for inspection with
`npx playwright show-trace <path-to-trace.zip>`.

```sh
npm ci
npx playwright install chromium
npm run test:e2e -- -g 'gate|split SSE'
```
