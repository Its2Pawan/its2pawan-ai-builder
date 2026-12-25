'use strict';

/**
 * Tiny JSON-file store for Its2Pawan AI Builder.
 *
 * Data layout (DATA_DIR, default ./data next to the project root):
 *   db.json                          { users: [], projects: [], sessions: {} }
 *   projects/<id>/files/...          generated project files
 *   projects/<id>/checkpoints/<cid>/files/...   checkpoint snapshots
 *
 * Project meta shape:
 *   { id, ownerId, name, type, prompt,
 *     status: 'idle' | 'building' | 'done' | 'error',
 *     creditsSpent, createdAt, updatedAt, logs: [], checkpoints: [] }
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');

const dbFile = path.join(dataDir, 'db.json');

function emptyDB() {
  return { users: [], projects: [], sessions: {} };
}

function loadDB() {
  fs.mkdirSync(dataDir, { recursive: true });
  let raw;
  try {
    raw = fs.readFileSync(dbFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return emptyDB();
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    const db = emptyDB();
    if (Array.isArray(parsed.users)) db.users = parsed.users;
    if (Array.isArray(parsed.projects)) db.projects = parsed.projects;
    if (parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
      db.sessions = parsed.sessions;
    }
    return db;
  } catch (err) {
    // Never silently wipe a corrupt database: keep a copy, then start fresh.
    const backup = `${dbFile}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(dbFile, backup);
    } catch (_) {
      /* best effort */
    }
    console.error(`[store] db.json was corrupt (${err.message}); backed up to ${backup}, starting fresh.`);
    return emptyDB();
  }
}

const db = loadDB();

/** Persist db to disk atomically (write temp file, then rename over). */
function saveDB() {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${dbFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, dbFile);
}

/** IDs become directory names, so strip anything that is not path-safe. */
function safeSegment(id) {
  const cleaned = String(id == null ? '' : id).replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || '_invalid';
}

function projectDir(id) {
  return path.join(dataDir, 'projects', safeSegment(id));
}

function projectFilesDir(id) {
  return path.join(projectDir(id), 'files');
}

function newId() {
  return crypto.randomUUID();
}

module.exports = { db, saveDB, dataDir, projectFilesDir, projectDir, newId };
