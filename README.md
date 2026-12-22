Repo for the [Public AI Libraries Project](https://publicai.network/libraries)!   

<hr width=500px>

<img width=500px src="assets/imgs/lib-logo.png"/>

## Browser tests

Run as a non-root user with Bash, Node.js 22.13+ and PostgreSQL server tools
(`initdb` and `pg_ctl`) on PATH. No existing database or API key is required.

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

The runner creates a temporary PostgreSQL cluster, applies migrations, seeds
test accounts, builds Next.js and starts the production server on loopback.
Use a clean worktree because the build writes to `.next`. Playwright drives
Chromium through the real kiosk and API. Only outbound NanoGPT requests use
a local test provider. Its fixtures include a generated blue WebM clip and a
one-second Ogg tone. The cluster is removed on exit.

For a focused run use `npm run test:e2e -- -g 'gate|split SSE'`. Failed tests
save a trace under `test-results/`. Inspect it with
`npx playwright show-trace <path-to-trace.zip>`.
