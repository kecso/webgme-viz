# `@webgme-viz/live-env`

A real `webgme-engine` server (in-memory storage, no authentication, no MongoDB, no Docker) preloaded from JSON fixtures, a headless-Chrome harness that runs the stock webgme browser client together with every `@webgme-viz/*` package, and the live integration suite.

```bash
pnpm test:live       # private server on a free port + all live specs
pnpm live:start      # background server on http://127.0.0.1:8898 (fixtures loaded)
pnpm live:status | live:logs | live:reset | live:stop
```

Full documentation (how it works, fixture format and authoring rules, writing specs, agent workflow, the bugs this found and fixed, limitations): [`docs/LIVE_TEST_ENVIRONMENT.md`](../../docs/LIVE_TEST_ENVIRONMENT.md).

| Path | Purpose |
| --- | --- |
| `config/live.config.cjs`, `config/memory-gmeauth.cjs` | gmeConfig (memory storage/auth) and the auth wrapper |
| `src/server.mjs`, `scripts/live.mjs` | server lifecycle and the CLI behind `pnpm live:*` |
| `src/fixtures.mjs` | JSON (webgme-json-importer) fixture loader and exporter |
| `src/harness.mjs`, `harness/` | esbuild bundle + page served by the engine (`window.live`) |
| `src/browser.mjs` | Chrome discovery (`CHROME_PATH`) and page helpers |
| `fixtures/` | `manifest.json` and the JSON states of `SignalFlow`, `SignalLibrary`, `Scratch` |
| `tests/*.live.test.ts` | the live specs |
