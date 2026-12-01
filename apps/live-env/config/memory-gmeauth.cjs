'use strict';
/**
 * webgme-engine's in-memory GMEAuth, with copy-on-read project metadata.
 *
 * Upstream bug (webgme-engine 2.32): the in-memory metadata store hands out its live project
 * objects and `SafeStorage.getProjects` then does `delete projectData.info` (and sets `rights`)
 * on them whenever a caller omits `info: true`. One such call wipes every project's info
 * (kind, audit trail), after which `duplicateProject` and `openProject` crash with
 * "Cannot read properties of undefined". MongoDB returns copies, so only this setup is affected.
 * Returning deep copies here makes it behave like the MongoDB-backed auth.
 */
const MemoryGMEAuth = require('webgme-engine/src/server/middleware/auth/memorygmeauth');

const clone = (value) => JSON.parse(JSON.stringify(value));

function CopyOnReadMemoryGMEAuth(session, gmeConfig) {
  const auth = new MemoryGMEAuth(session, gmeConfig);
  const store = auth.metadataStorage;
  const getProject = store.getProject;
  const getProjects = store.getProjects;
  store.getProject = (projectId, callback) => getProject(projectId).then(clone).nodeify(callback);
  store.getProjects = (callback) => getProjects().then(clone).nodeify(callback);
  return auth;
}

module.exports = CopyOnReadMemoryGMEAuth;
