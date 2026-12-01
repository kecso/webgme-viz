/**
 * JSON fixture loader and exporter for the live test environment.
 *
 * Projects are described as JSON states in the format of `webgme-json-importer`
 * (https://github.com/deepforge-dev/webgme-json-importer, `src/common/README.md`) and are
 * applied on top of a seed project through a node-side storage connection to the
 * running server. Because the server uses in-memory storage, this runs on every start.
 *
 * Fixture manifest (`fixtures/manifest.json`):
 *   {
 *     "importer": { "package": "webgme-json-importer" },
 *     "projects": [{
 *       "name": "SignalFlow", "owner": "guest", "seed": "EmptyProject",
 *       "kind": "SignalFlow", "description": "...",
 *       "states": ["signal-flow/1-metamodel.json", ...],     // one master commit per file
 *       "tags": { "v1": 0 },                                  // tag name -> index into `states`
 *       "branches": [{ "name": "dev", "fromIndex": 0, "states": ["..."] }]  // -1 = seed commit
 *     }]
 *   }
 *
 * webgme-json-importer 1.4.1 cannot be pointed at a whole project as-is, so each state is
 * applied with these (documented) accommodations, all isolated in this file so that a
 * fixed importer (or a fork) can drop them:
 *   1. The state is MERGED onto the current project state (the importer is a synchronizer
 *      and would otherwise delete everything the fixture does not mention, e.g. META sets).
 *   2. The root is addressed as `@path:` and `getPath(null)` / `loadByPath(root, '')` are
 *      tolerated by a thin core wrapper (the importer only supports non-root targets).
 *   3. META concepts created in the same fixture are not visible to `@meta:` lookups until
 *      they are in the META set, so a state is applied in passes:
 *        META concepts (shallow, in base-dependency layers, each registered in META)
 *        ->  root sets / member registry  ->  everything.
 *      Consequently: METAMODEL CONCEPTS LIVE DIRECTLY UNDER THE ROOT; models nest freely.
 *   4. `getAllMetaNodes` is unioned with a snapshot taken before mutations (the live lookup
 *      returns nothing after the first mutation).
 *
 * Reference rules inside a state: always use `@meta:<Concept>` for `base` pointers and for
 * references from inside a node (or `@guid:<guid>`
 * / `@path:<path>`) for concepts and other nodes; `@name:<name>` only resolves among the
 * children of the node it appears on (so it works for root-level `sets` and siblings).
 * A new node can carry a stable `"id": "@guid:<uuid>"` to be referenced from anywhere.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(import.meta.url);

const DICT_KEYS = ['attributes', 'registry', 'pointers', 'attribute_meta', 'pointer_meta', 'children_meta'];

// ---------------------------------------------------------------------------------------
// Pure state helpers (unit tested)
// ---------------------------------------------------------------------------------------

/** True when the exported node `cur` is the one a fixture child `fx` addresses. */
export function matchesNode(cur, fx) {
  const id = fx.id;
  if (!id) return false;
  const named = /^@(?:name|meta):(.+)$/.exec(id);
  if (named) return cur.attributes?.name === named[1];
  if (id.startsWith('@attribute:')) {
    const [, key, ...rest] = id.split(':');
    return String(cur.attributes?.[key]) === rest.join(':');
  }
  if (id.startsWith('@guid:')) return cur.guid === id.slice('@guid:'.length);
  if (id.startsWith('@path:')) return cur.path === id.slice('@path:'.length);
  return cur.id === id || cur.path === id;
}

function mergeSheets(current = [], incoming = []) {
  const bySetId = new Map(current.map((s) => [s.SetID, s]));
  for (const sheet of incoming) bySetId.set(sheet.SetID, { ...bySetId.get(sheet.SetID), ...sheet });
  return [...bySetId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Overlays `fixture` onto the exported `current` state without ever removing anything:
 * dictionaries are merged key-wise, sets are unioned, `MetaSheets` are merged by `SetID`
 * and children are matched by selector (unmatched fixture children are appended).
 */
export function mergeState(current, fixture) {
  const out = { ...current };
  for (const key of DICT_KEYS) {
    if (!fixture[key]) continue;
    out[key] = { ...(current[key] ?? {}), ...fixture[key] };
  }
  if (fixture.registry?.MetaSheets) {
    out.registry = { ...out.registry, MetaSheets: mergeSheets(current.registry?.MetaSheets, fixture.registry.MetaSheets) };
  }
  if (fixture.mixins) out.mixins = [...new Set([...(current.mixins ?? []), ...fixture.mixins])];
  if (fixture.sets) {
    out.sets = { ...(current.sets ?? {}) };
    for (const [name, members] of Object.entries(fixture.sets)) {
      out.sets[name] = [...new Set([...(current.sets?.[name] ?? []), ...members])];
    }
  }
  for (const key of ['member_attributes', 'member_registry']) {
    if (!fixture[key]) continue;
    out[key] = { ...(current[key] ?? {}) };
    for (const [setName, members] of Object.entries(fixture[key])) {
      out[key][setName] = { ...(current[key]?.[setName] ?? {}), ...members };
    }
  }
  const children = [...(current.children ?? [])];
  for (const child of fixture.children ?? []) {
    const idx = children.findIndex((c) => matchesNode(c, child));
    if (idx >= 0) children[idx] = mergeState(children[idx], child);
    else children.push(child);
  }
  out.children = children;
  return out;
}

function shallowConcept(child) {
  const out = {};
  for (const key of ['id', 'alias', 'attributes', 'registry', 'attribute_meta']) {
    if (child[key] !== undefined) out[key] = child[key];
  }
  if (child.pointers?.base) out.pointers = { base: child.pointers.base };
  return out;
}

function selectorName(selector) {
  const named = /^@(?:name|meta):(.+)$/.exec(selector ?? '');
  return named ? named[1] : undefined;
}

function conceptName(child) {
  return selectorName(child.id) ?? child.attributes?.name;
}

/**
 * Pass 1: create the root-level concepts (root children that any root set refers to, notably the
 * META concepts of `sets.MetaAspectSet`; shallow, `base` only) in dependency layers and register
 * each layer in the META set right away.
 * A concept whose `base` is `@meta:<Other>` of another concept of the same state is created one
 * layer after `<Other>`: the importer re-resolves a node's `base` relative to the new node,
 * which only works for absolute selectors such as `@meta:`, i.e. once `<Other>` is in META.
 * Returns the partial states to apply in order.
 */
export function conceptPasses(state) {
  const metaNames = new Set((state.sets?.MetaAspectSet ?? []).map(selectorName).filter(Boolean));
  // Every root child that a root set refers to must exist before the set pass (META or not).
  const referenced = new Set(
    Object.values(state.sets ?? {})
      .flat()
      .map(selectorName)
      .filter(Boolean),
  );
  const concepts = (state.children ?? []).filter((c) => referenced.has(conceptName(c)));
  const names = new Set(concepts.map(conceptName));
  const dependency = (child) => {
    const base = selectorName(child.pointers?.base);
    return base && names.has(base) ? base : null;
  };
  const placed = new Set();
  const layers = [];
  let remaining = [...concepts];
  while (remaining.length > 0) {
    const layer = remaining.filter((c) => {
      const dep = dependency(c);
      return dep === null || placed.has(dep);
    });
    if (layer.length === 0) {
      throw new Error(`Circular base references between concepts: ${remaining.map(conceptName).join(', ')}`);
    }
    for (const c of layer) placed.add(conceptName(c));
    remaining = remaining.filter((c) => !layer.includes(c));
    layers.push(layer);
  }
  // Creating nodes and patching sets in one pass races inside the importer, hence two passes per layer.
  return layers.flatMap((layer, i) => {
    const create = {};
    if (i === 0) for (const key of ['attributes', 'registry']) if (state[key] !== undefined) create[key] = state[key];
    create.children = layer.map(shallowConcept);
    const metaLayer = layer.filter((c) => metaNames.has(conceptName(c)));
    return metaLayer.length > 0
      ? [create, { sets: { MetaAspectSet: metaLayer.map((c) => `@name:${conceptName(c)}`) } }]
      : [create];
  });
}

/**
 * Pass 2: register the root sets; pass 3: apply their member attributes / registry.
 * Sets and member data must not share a pass: members only exist once the set patch is done.
 */
export function rootRefsPasses(state) {
  const passes = [];
  if (state.sets !== undefined) passes.push({ sets: state.sets });
  const members = {};
  for (const key of ['member_registry', 'member_attributes']) if (state[key] !== undefined) members[key] = state[key];
  if (Object.keys(members).length > 0) passes.push(members);
  return passes;
}

/** The final pass: everything except what the earlier root passes already applied. */
export function finalPass(state) {
  const { sets: _sets, member_registry: _reg, member_attributes: _attr, ...rest } = state;
  return rest;
}

/** Depth-first search over an exported state (handy for assertions on exported JSON). */
export function findInState(state, predicate) {
  if (predicate(state)) return state;
  for (const child of state.children ?? []) {
    const hit = findInState(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

export function findByName(state, name) {
  return findInState(state, (n) => n.attributes?.name === name);
}

export function childNames(state) {
  return (state.children ?? []).map((c) => c.attributes?.name);
}

// ---------------------------------------------------------------------------------------
// Engine / importer plumbing
// ---------------------------------------------------------------------------------------

const engines = new Map();

function loadEngine(importerPackage = process.env.LIVE_JSON_IMPORTER ?? 'webgme-json-importer') {
  const key = importerPackage;
  if (engines.has(key)) return engines.get(key);
  const webgme = require('webgme-engine');
  const requirejs = webgme.requirejs;
  const pkgJson = require.resolve(`${importerPackage}/package.json`);
  requirejs.config({
    paths: { [importerPackage]: path.join(path.dirname(pkgJson), 'src', 'common') },
  });
  const env = {
    webgme,
    Importer: requirejs(`${importerPackage}/JSONImporter`),
    Storage: requirejs('common/storage/nodestorage'),
    STORAGE_CONSTANTS: requirejs('common/storage/constants'),
    Core: requirejs('common/core/coreQ'),
  };
  engines.set(key, env);
  return env;
}

function silentLogger(webgme) {
  return webgme.Logger.create('live-env', {
    transports: [{ transportType: 'Console', options: { level: 'error', colorize: false, timestamp: false } }],
  });
}

const call = (fn) =>
  new Promise((resolve, reject) => fn((err, res) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(res))));

/** Opens a node-side storage connection (no token needed: authentication is disabled). */
export async function connectStorage({ url, gmeConfig, importerPackage }) {
  const env = loadEngine(importerPackage);
  const storage = env.Storage.createStorage(url, null, silentLogger(env.webgme), gmeConfig);
  await new Promise((resolve, reject) =>
    storage.open((state) =>
      state === env.STORAGE_CONSTANTS.CONNECTED ? resolve() : reject(new Error(`Cannot connect to ${url} (state ${state})`)),
    ),
  );
  return { env, storage, close: () => new Promise((resolve) => storage.close(resolve)) };
}

async function openProject(conn, projectId) {
  const [project, branches] = await new Promise((resolve, reject) =>
    conn.storage.openProject(projectId, (err, p, b) => (err ? reject(err) : resolve([p, b]))),
  );
  return { project, branches };
}

/** Core wrapper tolerating the importer's root-level calls (see header, accommodations 2 and 4). */
function createImporterCore(core, root) {
  let metaSnapshot = {};
  const refreshMeta = () => {
    metaSnapshot = { ...metaSnapshot, ...core.getAllMetaNodes(root) };
  };
  const wrapped = new Proxy(core, {
    get(target, prop) {
      if (prop === 'getPath') return (node) => (node ? target.getPath(node) : null);
      if (prop === 'loadByPath') return (r, p) => (p === '' ? Promise.resolve(r) : target.loadByPath(r, p));
      if (prop === 'getAllMetaNodes') return (r) => ({ ...metaSnapshot, ...target.getAllMetaNodes(r) });
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { wrapped, refreshMeta };
}

async function loadCoreAt(conn, project, commitHash, gmeConfig) {
  const commitObj = await call((cb) => project.loadObject(commitHash, cb));
  const core = new conn.env.Core(project, { globConf: gmeConfig, logger: silentLogger(conn.env.webgme) });
  const root = await core.loadRoot(commitObj.root);
  return { core, root };
}

/** Applies a JSON state onto a root in three passes (see header) and returns nothing. */
async function applyStateToRoot(conn, core, root, state) {
  await core.loadSubTree(root);
  const { wrapped, refreshMeta } = createImporterCore(core, root);
  refreshMeta();
  const importer = new conn.env.Importer(wrapped, root);
  const pass = async (partial) => {
    const merged = mergeState(await importer.toJSON(root), partial);
    await importer.apply(root, { ...merged, id: '@path:' });
  };
  for (const partial of conceptPasses(state)) {
    await pass(partial);
    await core.loadSubTree(root);
  }
  for (const partial of rootRefsPasses(state)) {
    await pass(partial);
    await core.loadSubTree(root);
  }
  refreshMeta();
  await pass(finalPass(state));
}

async function commitState(conn, project, branchName, parentHash, state, message, gmeConfig) {
  const { core, root } = await loadCoreAt(conn, project, parentHash, gmeConfig);
  await applyStateToRoot(conn, core, root, state);
  const persisted = core.persist(root);
  const result = await call((cb) =>
    project.makeCommit(branchName, [parentHash], core.getHash(root), persisted.objects, message, cb),
  );
  return result.hash;
}

async function restRequest(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url} failed: ${res.status} ${await res.text()}`);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

// ---------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------

/**
 * Applies JSON states (one commit each) onto an existing project's branch and returns
 * the commit hashes. This is also the entry point for ad-hoc, agent-written states.
 */
export async function applyStates({ url, gmeConfig, importerPackage, projectId, branchName = 'master', states, messages }) {
  const conn = await connectStorage({ url, gmeConfig, importerPackage });
  try {
    const { project, branches } = await openProject(conn, projectId);
    let parent = branches[branchName];
    if (!parent) throw new Error(`Branch ${branchName} does not exist in ${projectId}`);
    const hashes = [];
    for (const [i, state] of states.entries()) {
      parent = await commitState(conn, project, branchName, parent, state, messages?.[i] ?? `Applied JSON state ${i + 1}`, gmeConfig);
      hashes.push(parent);
    }
    return hashes;
  } finally {
    await conn.close();
  }
}

/** Creates a project from a seed and applies the given JSON states, one master commit each. */
export async function createProjectFromStates({
  url,
  gmeConfig,
  importerPackage,
  name,
  owner = 'guest',
  seed = 'EmptyProject',
  kind,
  description,
  states = [],
  messages,
  tags = {},
  branches = [],
}) {
  const projectId = `${owner}+${name}`;
  await restRequest(`${url}/api/v1/projects/${owner}/${name}`, 'PUT', { type: 'file', seedName: seed });
  if (kind || description) {
    await restRequest(`${url}/api/v1/projects/${owner}/${name}`, 'PATCH', { kind, description });
  }
  const conn = await connectStorage({ url, gmeConfig, importerPackage });
  try {
    const { project, branches: initial } = await openProject(conn, projectId);
    const hashes = [initial.master];
    for (const [i, state] of states.entries()) {
      const hash = await commitState(
        conn,
        project,
        'master',
        hashes[hashes.length - 1],
        state,
        messages?.[i] ?? `Applied JSON state ${i + 1}`,
        gmeConfig,
      );
      hashes.push(hash);
    }
    const hashAt = (index) => {
      const hash = hashes[index + 1];
      if (!hash) throw new Error(`State index ${index} is out of range for ${projectId}`);
      return hash;
    };
    for (const [tag, index] of Object.entries(tags)) {
      await call((cb) => project.createTag(tag, hashAt(index), cb));
    }
    for (const branch of branches) {
      let parent = hashAt(branch.fromIndex ?? -1);
      await call((cb) => project.createBranch(branch.name, parent, cb));
      for (const [i, state] of (branch.states ?? []).entries()) {
        parent = await commitState(
          conn,
          project,
          branch.name,
          parent,
          state,
          branch.messages?.[i] ?? `Applied JSON state ${i + 1} on ${branch.name}`,
          gmeConfig,
        );
      }
    }
    return { projectId, commits: hashes };
  } finally {
    await conn.close();
  }
}

/** Loads every project of a manifest into the running server. Returns the created project ids. */
export async function loadFixtures({ url, gmeConfig, manifestPath, log = () => {} }) {
  const manifest = await readJson(manifestPath);
  const baseDir = path.dirname(manifestPath);
  const importerPackage = manifest.importer?.package ?? process.env.LIVE_JSON_IMPORTER ?? 'webgme-json-importer';
  const created = [];
  for (const entry of manifest.projects ?? []) {
    const states = [];
    for (const file of entry.states ?? []) states.push(await readJson(path.join(baseDir, file)));
    const branches = [];
    for (const branch of entry.branches ?? []) {
      const branchStates = [];
      for (const file of branch.states ?? []) branchStates.push(await readJson(path.join(baseDir, file)));
      branches.push({ ...branch, states: branchStates, messages: branch.states });
    }
    log(`fixture ${entry.owner ?? 'guest'}+${entry.name}: seed ${entry.seed ?? 'EmptyProject'}, ${states.length} state(s)`);
    const { projectId } = await createProjectFromStates({
      url,
      gmeConfig,
      importerPackage,
      name: entry.name,
      owner: entry.owner,
      seed: entry.seed,
      kind: entry.kind,
      description: entry.description,
      states,
      messages: entry.states,
      tags: entry.tags,
      branches,
    });
    created.push(projectId);
  }
  return created;
}

/**
 * webgme-json-importer 1.4.1's exporter keeps only the LAST member of each set in
 * `member_registry` / `member_attributes`. This rebuilds both for the root node's sets
 * straight from the core (keys are member guids, like the exporter's).
 */
async function completeRootMemberData(core, root, state) {
  const registry = {};
  const attributes = {};
  for (const setName of core.getSetNames(root)) {
    for (const memberPath of core.getMemberPaths(root, setName)) {
      const member = await core.loadByPath(root, memberPath);
      if (!member) continue;
      const guid = core.getGuid(member);
      const regNames = core.getMemberRegistryNames(root, setName, memberPath);
      if (regNames.length > 0) {
        registry[setName] ??= {};
        registry[setName][guid] = Object.fromEntries(
          regNames.map((n) => [n, core.getMemberRegistry(root, setName, memberPath, n)]),
        );
      }
      const attrNames = core.getMemberAttributeNames(root, setName, memberPath);
      if (attrNames.length > 0) {
        attributes[setName] ??= {};
        attributes[setName][guid] = Object.fromEntries(
          attrNames.map((n) => [n, core.getMemberAttribute(root, setName, memberPath, n)]),
        );
      }
    }
  }
  state.member_registry = registry;
  state.member_attributes = attributes;
}

/**
 * Exports a project (branch head, or a given commit) as webgme-json-importer JSON.
 * Use it in tests to assert on server-side state after something happened in the browser,
 * and from the CLI (`pnpm --filter @webgme-viz/live-env export <projectId>`) to author fixtures.
 */
export async function exportProjectJson({ url, gmeConfig, importerPackage, projectId, branchName = 'master', commitHash }) {
  const conn = await connectStorage({ url, gmeConfig, importerPackage });
  try {
    const { project, branches } = await openProject(conn, projectId);
    const hash = commitHash ?? branches[branchName];
    if (!hash) throw new Error(`Branch ${branchName} does not exist in ${projectId}`);
    const { core, root } = await loadCoreAt(conn, project, hash, gmeConfig);
    await core.loadSubTree(root);
    const importer = new conn.env.Importer(createImporterCore(core, root).wrapped, root);
    const state = await importer.toJSON(root);
    await completeRootMemberData(core, root, state);
    return state;
  } finally {
    await conn.close();
  }
}
