'use strict';
/**
 * gmeConfig for the live test environment: a real webgme-engine server with
 *  - in-memory project storage (`storage.database.type = 'memory'`)
 *  - in-memory auth/metadata (webgme-engine's memorygmeauth with copy-on-read project metadata,
 *    see `memory-gmeauth.cjs`), guest user only
 *  => no MongoDB, no Redis, no Docker.
 *
 * Every WEBGME_* environment variable still overrides the config (webgme-engine
 * `overridefromenv`), e.g. `WEBGME_server_timeout=0`.
 */
const path = require('node:path');

const ENGINE_CONFIG = 'webgme-engine/config/config.default';

function createLiveConfig(options = {}) {
  // Always start from a pristine copy: the engine's default config is a mutable singleton.
  delete require.cache[require.resolve(ENGINE_CONFIG)];
  const config = require(ENGINE_CONFIG);
  const engineDir = path.dirname(require.resolve('webgme-engine/package.json'));
  const dataDir = options.dataDir ?? path.resolve(__dirname, '../.live');
  const fixturesDir = options.fixturesDir ?? path.resolve(__dirname, '../fixtures');
  const appDir = options.appDir ?? path.join(dataDir, 'app');

  config.server.port = Number(options.port ?? process.env.LIVE_PORT ?? 8898);
  config.server.log = {
    transports: [
      {
        transportType: 'File',
        options: { name: 'info-file', filename: path.join(dataDir, 'server.log'), level: 'info', json: false },
      },
      {
        transportType: 'File',
        options: { name: 'error-file', filename: path.join(dataDir, 'server-error.log'), level: 'error', json: false },
      },
    ],
  };

  config.storage.database.type = 'memory';
  config.authentication.enable = false;
  config.authentication.gmeAuth.path = path.join(__dirname, 'memory-gmeauth.cjs');

  config.blob.fsDir = path.join(dataDir, 'blob');
  config.client.appDir = appDir;
  // `.webgmex` files dropped into the fixtures directory become seeds, next to the engine's own.
  config.seedProjects.basePaths = [path.join(engineDir, 'seeds'), fixturesDir];

  require('webgme-engine/config/overridefromenv')(config);
  require('webgme-engine/config/validator').validateConfig(config);
  return config;
}

module.exports = createLiveConfig;
module.exports.createLiveConfig = createLiveConfig;
