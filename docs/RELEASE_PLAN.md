# Release plan

Status: plan only, nothing is published. The name is not decided.

## Where things stand

- This repository is a private pnpm workspace: 23 packages under `packages/`, all `@webgme-viz/*` at 0.1.0. They depend on each other through `workspace:*`.
- `dist/` is not in git: a consumer needs this checkout and has to build it (`pnpm build`).
- Consumers read this checkout as a sibling folder. This stays the interim setup until the first release:
  - `webgme-sylvii`: the client bundle (`src/ui/buildClientApp.js`, `src/ui/server.js`) maps `@webgme-viz/<x>` to `../webgme-viz/packages/<x>/dist/index.js`, or to `WEBGME_VIZ_ROOT` when that is set. The tests `stage11-multi-level-stv`, `stage14-afv-action-flows` and `stage15-sv-sequence-views` import `layout-elk`, `routing-core` and `sequence-editor` from there. sylvii uses 16 of the packages directly (`app`, `console`, `diagram-canvas`, `diagram-core`, `layout-elk`, `merge-workbench`, `object-browser`, `part-browser`, `project-manager`, `property-editor`, `routing-core`, `sequence-editor`, `text-editor`, `toolbar`, `tree`, `visualizer`).
  - `apps/live-env` links the engine as `link:../../../_DISSERTATION_/kecso-engine`. This should become a pinned GitHub dependency (`github:kecso/webgme-engine#<commit>`), as in `webgme-sylvii` and `webgme-merge-benchmark`.

## Shape: one package, parts as subpaths

npm names have one scope level (`@scope/name`), so `@webgme/viz/visualizer` cannot be a package name. It can be a subpath of a single package:

```js
import { WebGMEVisualizer } from '<pkg>/visualizer';
import { ElkLayoutEngine } from '<pkg>/layout-elk';
```

- A single published package, with each workspace package as one entry in its `exports` map (`./visualizer`, `./layout-elk`, …, plus `./package.json` and the CSS themes).
- References between the parts become relative imports inside the build, and the parts' third-party dependencies become the package's dependencies.
- There is one version and one publish, which suits an API that is still changing.
- A user installs all of it, even for one part. Tree-shaking keeps unused parts out of bundles, but heavy optional dependencies such as `elkjs` and the WASM router should stay optional or lazily loaded.
- This is how `@mui/material` works (`@mui/material/Button`). Like MUI's `@mui/x-*` packages, a part that grows heavy or needs its own release cycle can later become a separate package in the same scope.
- The workspace keeps its packages for development. The published package is assembled from their builds.

## Name (open)

- Under the `@webgme` npm scope, which we have access to, so it sits next to `webgme-engine`.
- `@webgme/viz` is the working candidate. Not decided.
- The repository name and the `@webgme-viz/*` workspace names do not have to change with it. Only the published package and the import paths of consumers do.

## Steps when we release

1. Decide the name.
2. Add the build that assembles the one package: per-part ESM entries, type declarations and the `exports` map. Check that the classic AMD/UMD build of `adapter-webgme-classic` still ships.
3. Pin the engine in `apps/live-env` to a GitHub commit instead of the `link:` path.
4. Publish 0.1.0 (needs `npm login` with access to the scope).
5. In `webgme-sylvii`: add the package as a dependency, change the imports from `@webgme-viz/<x>` to `<pkg>/<x>`, remove the sibling-folder lookup from `buildClientApp.js` and `server.js` and from the three tests, and resolve esbuild from sylvii's own dependencies.
