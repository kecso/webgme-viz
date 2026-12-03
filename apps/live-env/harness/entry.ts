/**
 * Browser-side harness: exposes `window.live`, which the live specs drive through
 * `page.evaluate`. The real webgme browser client (`GME.classes.Client`) comes from
 * `/webgme.classes.build.js`; every webgme-viz package is bundled from source.
 */
import * as app from '@webgme-viz/app';
import * as consolePkg from '@webgme-viz/console';
import * as partBrowser from '@webgme-viz/part-browser';
import * as diagramCanvas from '@webgme-viz/diagram-canvas';
import * as diagramCore from '@webgme-viz/diagram-core';
import * as flavorMeta from '@webgme-viz/flavor-meta';
import * as flavorModel from '@webgme-viz/flavor-model';
import * as layoutElk from '@webgme-viz/layout-elk';
import * as libraryManager from '@webgme-viz/library-manager';
import * as mergeWorkbench from '@webgme-viz/merge-workbench';
import * as objectBrowser from '@webgme-viz/object-browser';
import * as pluginRunner from '@webgme-viz/plugin-runner';
import * as projectManager from '@webgme-viz/project-manager';
import * as propertyEditor from '@webgme-viz/property-editor';
import * as sequenceEditor from '@webgme-viz/sequence-editor';
import * as textEditor from '@webgme-viz/text-editor';
import * as toolbar from '@webgme-viz/toolbar';
import * as tree from '@webgme-viz/tree';
import * as visualizer from '@webgme-viz/visualizer';

/** The real webgme-engine browser Client (intentionally untyped: its API is what we verify). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LiveClient = any;

type Callback<T> = (err: unknown, result?: T) => void;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function call<T = void>(fn: (cb: Callback<T>) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fn((err, result) => {
      if (err) reject(err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err)));
      else resolve(result as T);
    });
  });
}

async function waitFor<T>(probe: () => T | null | undefined | false, what: string, timeoutMs = 10000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await sleep(25);
  }
}

const clients: LiveClient[] = [];

/** Connects a fresh stock browser client to the server this page came from. */
async function createClient(): Promise<LiveClient> {
  const gmeConfig = await (await fetch('/gmeConfig.json')).json();
  const Client = (window as unknown as { GME: { classes: { Client: new (cfg: unknown) => LiveClient } } }).GME.classes
    .Client;
  const client = new Client(gmeConfig);
  await call((cb) => client.connectToDatabase(cb));
  clients.push(client);
  return client;
}

/** Connects, opens `projectId@branch` and waits until the root node and META are loaded. */
async function open(projectId: string, branchName: string | null = 'master'): Promise<LiveClient> {
  const client = await createClient();
  await call((cb) => client.selectProject(projectId, branchName, cb));
  await waitFor(() => client.getNode(''), 'the project root node');
  return client;
}

const counters = new Map<string, number>();
const runId = Math.random().toString(36).slice(2, 7);

/** Project-name-safe unique name, so specs never collide on the shared in-memory server. */
function uniqueName(prefix: string): string {
  const n = (counters.get(prefix) ?? 0) + 1;
  counters.set(prefix, n);
  return `${prefix}_${runId}_${n}`;
}

/** Duplicates `sourceId` into a fresh project (specs mutate copies, never the fixtures). */
async function fork(client: LiveClient, sourceId: string, prefix = 'Fork'): Promise<string> {
  const name = uniqueName(prefix);
  return call<string>((cb) => client.duplicateProject(sourceId, name, 'guest', cb));
}

/** Resolves once `client.getNode(path)` is available, i.e. its territory has been loaded. */
async function nodeAt(client: LiveClient, nodePath: string): Promise<LiveClient> {
  return waitFor(() => client.getNode(nodePath), `node ${nodePath}`);
}

/** Loads `patterns` into a territory and resolves after the first event batch. */
function loadTerritory(client: LiveClient, patterns: Record<string, { children: number }>): Promise<() => void> {
  return new Promise((resolve) => {
    let id: string | null = null;
    let done = false;
    id = client.addUI(null, () => {
      if (done) return;
      done = true;
      resolve(() => client.removeUI(id));
    });
    client.updateTerritory(id, patterns);
  });
}

/**
 * Waits until the client's pending commits reached the server (branch status `SYNC`), so a
 * node-side export of the project sees the browser-side changes. Call it after mutations.
 */
async function settle(client: LiveClient, quietMs = 150): Promise<void> {
  await sleep(quietMs);
  if (client.getActiveBranchName() === null) return;
  await waitFor(() => client.getBranchStatus() === 'SYNC', 'the branch to be in SYNC with the server', 15000);
  await sleep(50);
}

async function disconnectAll(): Promise<void> {
  for (const client of clients.splice(0)) {
    await new Promise<void>((resolve) => {
      try {
        client.disconnectFromDatabase(() => resolve());
      } catch {
        resolve();
      }
    });
  }
}

export const live = {
  viz: {
    app,
    console: consolePkg,
    partBrowser,
    diagramCanvas,
    diagramCore,
    flavorMeta,
    flavorModel,
    layoutElk,
    libraryManager,
    mergeWorkbench,
    objectBrowser,
    pluginRunner,
    projectManager,
    propertyEditor,
    sequenceEditor,
    textEditor,
    toolbar,
    tree,
    visualizer,
  },
  sleep,
  call,
  waitFor,
  createClient,
  open,
  fork,
  nodeAt,
  loadTerritory,
  settle,
  uniqueName,
  disconnectAll,
};

export type LiveHarness = typeof live;

declare global {
  interface Window {
    live: LiveHarness;
  }
}

window.live = live;
