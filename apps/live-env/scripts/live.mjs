#!/usr/bin/env node
/**
 * CLI for the live test environment.
 *
 *   start   [--port N] [--no-fixtures]   start the server in the background (waits until ready)
 *   serve   [--port N] [--no-fixtures]   run the server in the foreground (Ctrl+C to stop)
 *   stop                                  stop the background server
 *   status                                show whether it runs, its URL and the projects on it
 *   reset   [--port N] [--no-fixtures]   stop + start (memory storage => back to pristine fixtures)
 *   logs    [-f]                          print (or follow) the server logs
 *   init    [--manifest FILE]            load fixtures into the running server
 *   export  <projectId> [file] [--branch B] [--commit H]
 *                                         dump a project as webgme-json-importer JSON
 *
 * Runtime data (pid file, logs, blob storage, built harness) lives in `apps/live-env/.live/`.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const dataDir = path.join(appRoot, '.live');
const stateFile = path.join(dataDir, 'server.json');
const readyFile = path.join(dataDir, 'ready.json');
const outFile = path.join(dataDir, 'serve.out');
const require = createRequire(import.meta.url);

const [command, ...rest] = process.argv.slice(2);

function parseArgs(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (key === 'no-fixtures' || key === 'follow') flags[key] = true;
      else flags[key] = args[++i];
    } else if (arg === '-f') flags.follow = true;
    else positional.push(arg);
  }
  return { flags, positional };
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runningState() {
  const state = readState();
  if (state && isAlive(state.pid)) return state;
  if (state) {
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(readyFile, { force: true });
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serve({ flags }) {
  const { startLiveServer } = await import('../src/server.mjs');
  const running = runningState();
  if (running) throw new Error(`Already running (pid ${running.pid}) at ${running.url}`);
  const server = await startLiveServer({
    port: flags.port ? Number(flags.port) : undefined,
    dataDir,
    fixtures: !flags['no-fixtures'],
    log: (m) => console.log(`[live] ${m}`),
  });
  await fsp.writeFile(stateFile, JSON.stringify({ pid: process.pid, url: server.url, port: server.port }));
  await fsp.writeFile(readyFile, JSON.stringify({ pid: process.pid, projects: server.projects }));
  console.log(`[live] ready: ${server.url}  projects: ${server.projects.join(', ') || '(none)'}`);
  const shutdown = async () => {
    await server.stop().catch(() => {});
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(readyFile, { force: true });
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function start({ flags }) {
  const running = runningState();
  if (running) {
    console.log(`live server already running (pid ${running.pid}) at ${running.url}`);
    return;
  }
  await fsp.mkdir(dataDir, { recursive: true });
  fs.rmSync(readyFile, { force: true });
  const out = fs.openSync(outFile, 'w');
  const args = [fileURLToPath(import.meta.url), 'serve'];
  if (flags.port) args.push('--port', flags.port);
  if (flags['no-fixtures']) args.push('--no-fixtures');
  const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', out, out], cwd: appRoot });
  child.unref();
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (fs.existsSync(readyFile)) {
      const state = readState();
      const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
      console.log(`live server ready (pid ${state?.pid}): ${state?.url}`);
      console.log(`projects: ${ready.projects.join(', ') || '(none)'}`);
      console.log(`logs: ${path.relative(process.cwd(), path.join(dataDir, 'server.log'))}   stop: pnpm live:stop`);
      return;
    }
    if (!isAlive(child.pid)) {
      console.error(fs.readFileSync(outFile, 'utf8'));
      throw new Error('The live server exited during startup (see output above).');
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for the live server; see ${outFile}`);
}

async function stop() {
  const state = runningState();
  if (!state) {
    console.log('live server is not running');
    return;
  }
  process.kill(state.pid, 'SIGTERM');
  const deadline = Date.now() + 15000;
  while (isAlive(state.pid) && Date.now() < deadline) await sleep(100);
  if (isAlive(state.pid)) process.kill(state.pid, 'SIGKILL');
  fs.rmSync(stateFile, { force: true });
  fs.rmSync(readyFile, { force: true });
  console.log(`stopped live server (pid ${state.pid})`);
}

async function status() {
  const state = runningState();
  if (!state) {
    console.log('live server: not running  (start it with `pnpm live:start`)');
    process.exitCode = 1;
    return;
  }
  console.log(`live server: running (pid ${state.pid}) at ${state.url}`);
  try {
    const res = await fetch(`${state.url}/api/v1/projects`);
    const projects = await res.json();
    for (const p of projects) console.log(`  ${p._id}${p.info?.kind ? `  [${p.info.kind}]` : ''}`);
  } catch (err) {
    console.log(`  (could not list projects: ${err.message})`);
  }
}

async function logs({ flags }) {
  const file = path.join(dataDir, 'server.log');
  if (!fs.existsSync(file)) {
    console.log('no logs yet');
    return;
  }
  process.stdout.write(fs.readFileSync(file, 'utf8'));
  if (!flags.follow) return;
  let position = fs.statSync(file).size;
  fs.watchFile(file, { interval: 300 }, (cur) => {
    if (cur.size > position) {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(cur.size - position);
      fs.readSync(fd, buf, 0, buf.length, position);
      fs.closeSync(fd);
      process.stdout.write(buf);
    }
    position = cur.size;
  });
  await new Promise(() => {});
}

function gmeConfigFor(state) {
  return require('../config/live.config.cjs')({ port: state.port, dataDir });
}

function requireRunning() {
  const state = runningState();
  if (!state) throw new Error('The live server is not running. Start it with `pnpm live:start`.');
  return state;
}

async function init({ flags }) {
  const state = requireRunning();
  const { loadFixtures } = await import('../src/fixtures.mjs');
  const { DEFAULT_MANIFEST } = await import('../src/server.mjs');
  const created = await loadFixtures({
    url: state.url,
    gmeConfig: gmeConfigFor(state),
    manifestPath: path.resolve(flags.manifest ?? DEFAULT_MANIFEST),
    log: (m) => console.log(`[live] ${m}`),
  });
  console.log(`loaded: ${created.join(', ')}`);
}

async function exportCmd({ flags, positional }) {
  const state = requireRunning();
  const [projectId, file] = positional;
  if (!projectId) throw new Error('Usage: export <projectId> [file] [--branch B] [--commit H]');
  const { exportProjectJson } = await import('../src/fixtures.mjs');
  const json = await exportProjectJson({
    url: state.url,
    gmeConfig: gmeConfigFor(state),
    projectId,
    branchName: flags.branch ?? 'master',
    commitHash: flags.commit,
  });
  const text = JSON.stringify(json, null, 2);
  if (file) {
    await fsp.writeFile(file, `${text}\n`);
    console.log(`wrote ${file}`);
  } else {
    console.log(text);
  }
}

const commands = {
  start,
  serve,
  stop,
  status,
  logs,
  init,
  export: exportCmd,
  async reset(args) {
    await stop();
    await start(args);
  },
};

const handler = commands[command ?? ''];
if (!handler) {
  console.error(`Usage: live.mjs <${Object.keys(commands).join('|')}> [options]\nSee the header of scripts/live.mjs.`);
  process.exit(2);
}
handler(parseArgs(rest)).catch((err) => {
  console.error(process.env.LIVE_DEBUG && err instanceof Error ? err.stack : err instanceof Error ? err.message : err);
  process.exit(1);
});
