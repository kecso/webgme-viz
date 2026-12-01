# Live test environment (real webgme server, no Docker)

`apps/live-env` runs the components against a **real `webgme-engine` server and the stock webgme browser client**, in the same repository and without MongoDB, Redis or Docker. It exists because unit tests with mocks cannot catch a mismatch between what the components call (`GmeClientLike`) and what webgme really does. Writing it found a number of such mismatches; they are fixed in the same change and listed in [Bugs found and fixed](#bugs-found-and-fixed-by-this-environment).

- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Fixtures: JSON projects](#fixtures-json-projects)
- [Writing a live spec](#writing-a-live-spec)
- [Working with an agent](#working-with-an-agent)
- [What the real client does that mocks do not](#what-the-real-client-does-that-mocks-do-not)
- [Bugs found and fixed by this environment](#bugs-found-and-fixed-by-this-environment)
- [Limitations and what is not covered](#limitations-and-what-is-not-covered)
- [Swapping in the json importer fork](#swapping-in-the-json-importer-fork)

## Quick start

Requirements: Node >= 20.19 (22 recommended), `pnpm install`, and a Chrome or Chromium binary for the browser specs (found automatically on common paths; otherwise set `CHROME_PATH` or `PUPPETEER_EXECUTABLE_PATH`). Nothing is downloaded at test time.

```bash
pnpm test:live          # starts a private server on a free port, runs every live spec, stops it
```

For interactive work (exploring, authoring fixtures, pointing an agent at it):

```bash
pnpm live:start         # background server on http://127.0.0.1:8898 with the fixtures loaded (~2 s)
pnpm live:status        # running? URL, projects on it
pnpm live:logs -f       # follow the server logs
pnpm live:reset         # stop + start: storage is in memory, so this restores the pristine fixtures
pnpm live:stop

# the underlying CLI has a few more commands (run from the repo root)
pnpm --filter @webgme-viz/live-env init                     # (re)load fixtures into the running server
pnpm --filter @webgme-viz/live-env export guest+SignalFlow out.json   # dump a project as importer JSON
pnpm --filter @webgme-viz/live-env serve                    # foreground server (Ctrl+C stops)
```

`pnpm test:live` reuses a running server when `LIVE_URL=http://127.0.0.1:8898` is set. The specs only mutate forks of the fixture projects but leave those forks behind, so `pnpm live:reset` afterwards restores a clean server. Runtime data (pid file, logs, blob storage, the bundled harness) lives in `apps/live-env/.live/`, which is git-ignored.

The live suite is deliberately **not** part of `pnpm test` / `pnpm test:coverage` (it needs Chrome and a server). Run it as its own CI job.

## How it works

```
 vitest globalSetup ─► startLiveServer()  ─► webgme-engine (memory storage, memory auth, no authentication)
                                              │   ├─ seeds: engine seeds + fixtures/ (.webgmex files dropped there become seeds)
                                              │   └─ client.appDir = .live/app  (harness page + esbuild bundle)
                                              ▼
 fixtures/manifest.json ─► JSON importer ─► node-side storage connection ─► projects with history, tags, branches
                                              ▲
 headless Chrome (puppeteer-core) ─► page served BY the engine ─► window.live  (stock GME.classes.Client + our packages)
```

- **Server** (`config/live.config.cjs`, `src/server.mjs`): `storage.database.type = 'memory'` for project data, `authentication.enable = false` (everything runs as the `guest` user), and a small wrapper around the engine's `memorygmeauth` for the user/project metadata, which would otherwise need MongoDB (`config/memory-gmeauth.cjs`; see the engine quirk below). Every `WEBGME_*` environment variable still overrides the config.
- **Harness** (`harness/entry.ts`, `src/harness.mjs`): all workspace packages are bundled from source with esbuild (no `pnpm build` needed) together with the unmodified browser client bundle `webgme-engine/dist/webgme.classes.build.js`. The page is served by the engine itself (`client.appDir`), so the client talks to its own origin: no CORS, no proxy. `window.live` offers `open(projectId, branch)`, `fork(client, sourceId, prefix)`, `settle(client)`, `loadTerritory`, `waitFor`, and the bundled packages as `live.viz.*`.
- **Specs** (`tests/*.live.test.ts`): vitest runs in Node, drives the page with `page.evaluate`, and verifies the *server side* afterwards through `exportJson(projectId)` (a node-side storage connection that dumps the project as importer JSON). A spec fails on any browser `pageerror` / `console.error`.
- **Authentication and MongoDB are intentionally out of scope** (they are covered elsewhere). Scenarios that need other users, organizations or rights (`transferProject` to another owner, rights editing) are therefore not exercised here.

## Fixtures: JSON projects

Projects are described as [`webgme-json-importer`](https://github.com/deepforge-dev/webgme-json-importer) JSON, which suits agentic editing better than binary `.webgmex` files (diffable, reviewable, easy to extend). A `.webgmex` can still be used: drop it into `apps/live-env/fixtures/` and it becomes a seed that the manifest (or a spec) can reference by name.

`fixtures/manifest.json`:

```jsonc
{
  "importer": { "package": "webgme-json-importer" },
  "projects": [{
    "name": "SignalFlow", "owner": "guest", "seed": "EmptyProject",
    "kind": "SignalFlow", "description": "...",
    "states": ["signal-flow/1-metamodel.json", "signal-flow/2-model.json", "signal-flow/3-tuning.json"],  // one master commit per file
    "tags": { "v1": 1, "v2": 2 },                       // tag name -> index into `states`
    "branches": [{ "name": "dev", "fromIndex": 1, "states": ["signal-flow/4-dev-filter.json"] }]   // -1 = seed commit
  }]
}
```

Shipped projects:

| Project | Content |
| --- | --- |
| `SignalFlow` | A DSML for signal-flow diagrams: concepts `Component` (abstract), `Source`, `Gain`, `Sink`, `Port`, `Signal` (connection), `System`, on two sheets (`Blocks`, `Wiring`), with positions; a `Pipeline` model (3 blocks with ports, 2 `Signal` connections); 4 master commits, tags `v1`/`v2`, and a `dev` branch that adds a `Filter` concept. |
| `SignalLibrary` | A library project (quantities and devices on two sheets) that the library specs add to other projects. |
| `Scratch` | A bare `EmptyProject` copy (FCO only). |

Specs never mutate these; they `fork` them (`duplicateProject`) first.

### Authoring rules (what the loader supports)

The importer is designed to synchronize a *node*, not to build a whole project, so `src/fixtures.mjs` applies each state with a few accommodations (all isolated in that file so a fixed importer can drop them):

1. A state is **merged onto the current project state** instead of replacing it (the importer would delete everything a fixture does not mention, e.g. the META sets).
2. The root is addressed as `@path:`; `getPath(null)` / `loadByPath(root, '')` are tolerated by a thin core wrapper.
3. META concepts are applied in passes (concepts in base-dependency layers, each registered in the META set; then root sets and member registry; then everything else), because `@meta:` lookups only see concepts that are already in the META set. Consequently **metamodel concepts live directly under the root; models nest freely.**
4. `getAllMetaNodes` is unioned with a snapshot taken before the mutation (the live lookup returns nothing after the first change).
5. Because the exported member registry is lossy in the importer, `exportProjectJson` completes it from the core.

Reference rules inside a state: use `@meta:<Concept>` for `base` pointers and for references to concepts from inside a node; use `"id": "@guid:<uuid>"` on a new node to give it a stable identity that other nodes can point to (ports, connection ends); `@name:<name>` only resolves among the children of the node it appears on (which is enough for root-level `sets` and siblings). Exports key META rules and set members by **guid**, not by name. **A concrete concept derived from an abstract one needs `"isAbstract": false` in its `registry`**, because abstractness is inherited (otherwise the part browser hides it and it cannot be instantiated).

## Writing a live spec

```ts
import { describe, expect, it } from 'vitest';
import { findByName } from '../src/fixtures.mjs';
import { useLive } from './helpers/live';

describe('my feature on a live webgme server', () => {
  const live = useLive();             // one headless Chrome per spec file

  it('does the thing', async () => {
    const r = await live.run((page) =>        // fails on browser errors
      page.evaluate(async () => {
        const { open, fork, viz, waitFor, settle } = window.live;
        const seed = await open('guest+SignalFlow');
        const client = await open(await fork(seed, 'guest+SignalFlow', 'MyFeature'));
        // ... drive the component / client ...
        await settle(client);              // wait until the commits reached the server
        return { id: client.getActiveProjectId() };
      }),
    );
    const state = await live.exportJson(r.id);   // verify what the SERVER stored
    expect(findByName(state, 'Pipeline')).toBeDefined();
  });
});
```

Rules of thumb: work on forks; call `settle(client)` before `exportJson`; space mutations out (see below); open `useLive()` at `describe` level.

## Working with an agent

An agent can use the environment as a feedback loop for component work:

1. `pnpm live:start`, then author or change a fixture JSON (`apps/live-env/fixtures/...`) and `pnpm live:reset` (about 2 s) to see it, or build a project from inline JSON states in a spec (`applyStates` in `src/fixtures.mjs`, shown in `fixtures.live.test.ts`).
2. Run one spec: `LIVE_URL=http://127.0.0.1:8898 pnpm --filter @webgme-viz/live-env exec vitest run --config vitest.config.ts tests/meta-editor.live.test.ts`.
3. Inspect the server-side result as JSON: `pnpm --filter @webgme-viz/live-env export <projectId> out.json`, optionally for a branch or commit (`--branch B`, `--commit H`).

## What the real client does that mocks do not

Observed while writing the specs; none of these were deep-dived in the engine, they are recorded so nobody rediscovers them:

- **One commit per round trip.** Mutating calls made in the *same tick* can overwrite each other (only the first lands; a rename followed immediately by a delete of the library lost the delete). User-driven flows are unaffected, and every flavor wraps related edits in `startTransaction` / `completeTransaction`, which does work. In specs wait between independent intents (`await sleep(350)`) or `settle(client)`.
- **Multi-step edits of a freshly created node must be one transaction**; outside one, the follow-up edits go to a stale node object and are lost.
- `copyMoreNodes` / `moveMoreNodes` return `undefined` (not the created paths), so `ContainmentScope.pasteSelection()` returns an empty list on a real client. The paste itself works.
- A library imported from a `.webgmex` file records the package's embedded origin project, so its `origin` is not null.
- `watchProject` delivers branch events only (tag events are not delivered); `getCommits` returns the newest commit first.
- Methods that do not exist on the stock client: `delMember` (use `removeMember`), `renameProject`, `getValidConnectionTypes`. The first is handled by an existing fallback, the second by the project service capability flags, the third by the new fallback described below.
- The importer export only lists *pointer* rules (rule-level `max === 1`) under `pointer_meta` and omits sets.
- **Engine quirk (memory auth only):** after a `getProjects` call without `info: true`, `memorygmeauth` loses the `info` (creation/modification data) of the projects it returned (observed as `Cannot read properties of undefined (reading 'createdAt')` in the library spec). The test environment therefore hands out copies of the project metadata (`config/memory-gmeauth.cjs`), and the library service now also asks for `info: true`. The Mongo-backed auth was not tested here.

## Bugs found and fixed by this environment

Each of these was invisible to the mock-based unit tests and reproduced only against the real client. They are fixed in this PR; the live specs and unit tests guard them.

| # | Area | Symptom on a real server | Fix |
| --- | --- | --- | --- |
| 1 | `setMemberRegistry` argument order | Moving a node on a meta sheet, dropping onto a sheet, creating a node on a sheet and moving members in the ModelEditor threw "Parameter 'path' is not a valid path". The component called `(nodeId, setName, memberId, ...)`; the client takes `(path, memberPath, setId, name, value)`. | Contract type, `MetaSheetScope`, `flavor-meta`, `ContainmentScope`, playground and every mock changed to member-before-set. Guarded by `contract.live.test.ts`. |
| 2 | `copyMoreNodes` / `moveMoreNodes` signature | The target container was passed as a second argument (and became the commit message); copy, move and paste in the ModelEditor could not work. | `parentId` goes inside the parameters (`MoreNodesParams` type). Guarded by `contract.live.test.ts`. |
| 3 | MetaEditor part browser | `createMetaEditorFlavor()` had no `partBrowser` config, so the part browser listed only the children valid for ROOT (just FCO) and never showed library concepts. | The flavor resolves **all meta nodes** (with fully qualified names, namespace and library category) by default (`resolveAllMetaConcepts`, `createMetaPartBrowserConfig`); overridable via `partBrowser`. |
| 4 | `<gme-app server="...">` connector | `serverUrl` was written to `cfg.server` as a string, while the client expects an object; a cross-origin `serverUrl` was silently ignored by the stock client, which always uses the page origin. | `cfg.server = { protocol, host, port }` plus `cfg.serverUrl`; without a custom `ClientCtor`, a `serverUrl` whose origin differs from the page now fails with an explicit error instead of connecting somewhere else. |
| 5 | **Meta rule format** | Containment, pointer and set rules were not rendered on a real server (library viewer and MetaEditor sheets showed nodes without containment edges), cardinality labels were missing, consistency checks and the part browser's "valid children" list saw no targets. The real `getJsonMeta()` / `getOwnJsonMeta()` lists targets as **path strings in parallel arrays** (`items`, `minItems`, `maxItems`); the components expected `{ id, min, max }` objects. | New `getMetaRuleItems` / `findMetaRuleItem` normalizer in `@webgme-viz/visualizer` (accepts both shapes); all readers use it; `GmeJsonMeta` types the real shape; the playground mock now emits the real format. |
| 6 | **Creating pointer / set rules** | A pointer or set created in the MetaEditor was stored with per-target limits only. webgme decides "pointer or set" from the rule-level limit, so on a real server the new rule was not a valid pointer, was missing from exports and the importer, and deleting the last target left an empty rule. | `addPointerRuleTarget` / `removePointerRuleTarget` (`flavor-meta`) create rules with `setPointerMeta` (rule-level `min`/`max`: pointer `0..1`, set `-1..-1`), repair rules that lack limits, and drop the whole rule when its last target goes (also used by "Rename relation"). New `setPointerMeta` in the client contract. |
| 7 | **Creating connections in the ModelEditor** | No connection could be drawn on a real server: the connection type came only from `client.getValidConnectionTypes`, which the stock client does not have. | `resolveValidConnectionTypes` (`flavor-model`): without that method the valid types are derived from the META (concrete types with `src`/`dst` rules accepted by the endpoints and valid in the container). A client that provides the method is still trusted. |
| 8 | Library service project list | The source-project list was requested without `info`, which exposed the engine memory-auth quirk above (hardening; not known to matter with Mongo auth). | `listSourceProjects` asks for `{ branches, rights, info }`. |
| 9 | **Part Browser valid children** | On a real client `node.getValidChildrenTypes()` (deprecated) returns only the direct containment rule targets, not the types derived from them: a container allowing the abstract `Component` offered nothing creatable (`Gain`, `Sink`, `Source` were missing). | `resolvePartBrowserItems` uses `getValidChildrenTypesDetailed(aspect, true)` like the classic PartBrowser (derived types included; saturated types disabled with a reason), falling back to the old lookups. |
| 10 | **Abstractness is inherited** | `isAbstract` is a registry value and so is inherited: a type derived from an abstract concept is abstract itself unless it sets `isAbstract: false`. "Create new meta type derived from X" on an abstract X produced an uninstantiable type, and the fixtures' concrete concepts were hidden from the part browser. | The derive drop opts out explicitly (`isAbstract: false`) when the base is abstract; the fixtures set it on their concrete concepts (see the authoring rule below). |

Tests: `packages/visualizer/tests/meta-rules.test.ts`, `packages/flavor-meta/tests/pointer-rules.test.ts`, `packages/flavor-meta/tests/libraries-and-sheets.test.ts` (real rule format, default part browser), `packages/flavor-model/tests/connection-types.test.ts`, `packages/app/tests/app.test.ts` (connector), and the live specs below.

## Live specs

| Spec | What it proves on the real server |
| --- | --- |
| `contract.live.test.ts` | Every `GmeClientLike` method the components use exists on the real client with the argument order we call it with; documents the methods it lacks; member-registry, copy/move and META-set calls persist. |
| `project-manager.live.test.ts` | List with rights/branches/tags/history, create from blank/seed/duplicate/`.webgmex`, auto-merge and squash, events, info edits, export, and the headless controller on the real service. |
| `library-manager.live.test.ts` | Add a library from a project, URL, file and seed; list, refresh from origin, rename, remove; the read-only library viewer scope sheet by sheet. |
| `meta-editor.live.test.ts` | Sheet projection with the real rule format, the two-way drop chooser (show on sheet / create derived type), creating inheritance/containment/pointer/set rules, cardinality, sheets, rename/delete of relations, all verified server-side. |
| `model-editor.live.test.ts` | Pipeline projection (boxes, ports, connections), move/rename/connect/drop-instance/copy-paste/delete, and read-only on a selected commit. |
| `part-browser.live.test.ts` | The part browser on the real client: valid parts including derived types, SVG previews (default box colors from the META), list/grid layout, creation by click, keyboard and drag payload verified on the server, and previews for MetaEditor concepts including a library. |
| `app.live.test.ts` | Connector against the real client (branch, errors), `<gme-app>` attribute-driven (re)connect, and context-wired elements. |
| `fixtures.live.test.ts` | Fixture loading (history, tags, branches), inline JSON authoring and export. |

## Limitations and what is not covered

- Guest user only: no users, organizations, rights editing or project transfer to another owner; Mongo/Redis-backed behavior (including the real auth module) is out of scope.
- Browser-side only through headless Chrome; there is no Node-only (jsdom) run of the stock client. Visual rendering is not asserted (scene graph and server state are).
- Fixture loading works around the importer's limitations (see [Authoring rules](#authoring-rules-what-the-loader-supports)); `resolveMerge` with real conflicts, tag events and `squashCommits` on conflicting histories are not covered.
- Specs share one server and run sequentially (`fileParallelism: false`).

## Swapping in the json importer fork

The importer package is a manifest setting: `"importer": { "package": "webgme-json-importer" }`, or the environment variable `LIVE_JSON_IMPORTER` (it must provide `JSONImporter`). Point it at the fork (for example a `file:` or git dependency added to `apps/live-env`) and run `pnpm test:live`. If the fork can apply a state to the root and resolve `@meta:` references of concepts created in the same state, the accommodations in `src/fixtures.mjs` become no-ops and can be removed, which would also lift the "concepts live directly under the root" authoring rule.
