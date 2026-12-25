'use strict';

/**
 * Its2Pawan AI Builder - Express server.
 *
 * API contract:
 *   GET    /api/health
 *   POST   /api/auth/register | /api/auth/login | /api/auth/logout
 *   GET    /api/me                       (guest session auto-created)
 *   POST   /api/projects                 (10 credits, async build)
 *   GET    /api/projects
 *   GET    /api/projects/:id             (meta + files + checkpoints)
 *   GET    /api/projects/:id/logs
 *   GET    /api/projects/:id/file?path=
 *   PUT    /api/projects/:id/file        (512KB limit, traversal guard)
 *   POST   /api/projects/:id/generate    (10 credits, async build)
 *   POST   /api/projects/:id/checkpoint
 *   POST   /api/projects/:id/rollback
 *   DELETE /api/projects/:id
 *   POST   /api/projects/:id/rename
 *   POST   /api/projects/:id/duplicate
 *   GET    /api/projects/:id/download    (zip)
 *   GET    /api/plans
 *   POST   /api/credits/reset            (x-admin-key header)
 *   Static public/ + SPA fallback.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');

const { db, saveDB, projectDir, projectFilesDir, newId } = require('./src/store');
const {
  hashPassword,
  verifyPassword,
  createSession,
  clearSession,
  currentUser,
  publicUser,
  COOKIE_NAME,
} = require('./src/auth');
const { runBuild } = require('./src/agent');
const { createZip } = require('./src/zip');

const { version } = require('./package.json');

const PORT = Number(process.env.PORT) || 3000;
const BUILD_COST = 10;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_PROMPT_CHARS = 8000;
const MAX_NAME_CHARS = 100;
const PROJECT_TYPES = new Set([
  'paper-plugin',
  'discord-js',
  'discord-py',
  'web-app',
  'chrome-extension',
]);
const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '1mb' }));

/* ------------------------------ helpers ------------------------------ */

function nowIso() {
  return new Date().toISOString();
}

function fail(res, status, message) {
  return res.status(status).json({ error: message });
}

/** Resolve `rel` inside `base`; return null on traversal / absolute paths. */
function resolveInside(base, rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0')) return null;
  if (path.isAbsolute(rel)) return null;
  const baseResolved = path.resolve(base);
  const resolved = path.resolve(baseResolved, rel);
  if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) return null;
  return resolved;
}

/** Relative file paths (posix style) under dir, sorted. Missing dir -> []. */
function listFiles(dir) {
  const out = [];
  function walk(current, prefix) {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  }
  walk(dir, '');
  return out;
}

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  let entries;
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function projectMeta(project) {
  return {
    id: project.id,
    ownerId: project.ownerId,
    name: project.name,
    type: project.type,
    prompt: project.prompt,
    status: project.status,
    creditsSpent: project.creditsSpent,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    checkpoints: project.checkpoints || [],
  };
}

function projectDetail(project) {
  return {
    ...projectMeta(project),
    files: listFiles(projectFilesDir(project.id)),
    logs: project.logs || [],
  };
}

/** Current user (guest auto-created) + their project, or sends 404. */
function ownedProject(req, res) {
  const user = currentUser(req, res);
  const project = db.projects.find(
    (p) => p.id === req.params.id && p.ownerId === user.id
  );
  if (!project) {
    fail(res, 404, 'Project not found');
    return null;
  }
  return { user, project };
}

function hasSessionCookie(req) {
  const header = req.headers.cookie || '';
  return header.split(';').some((part) => part.trim().startsWith(`${COOKIE_NAME}=`));
}

function pushLog(project, level, msg) {
  if (!Array.isArray(project.logs)) project.logs = [];
  project.logs.push({ t: nowIso(), level: String(level || 'info'), msg: String(msg) });
  if (project.logs.length > 500) project.logs = project.logs.slice(-500);
}

/**
 * Kick off an async build through src/agent.js. Credits must already be
 * deducted by the caller. Never rejects into the request handler.
 */
function startBuild(project, prompt, type, provider) {
  project.status = 'building';
  project.updatedAt = nowIso();
  pushLog(project, 'info', 'Build started.');
  saveDB();

  let lastSave = 0;
  const log = (level, msg) => {
    pushLog(project, level, msg);
    project.updatedAt = nowIso();
    const now = Date.now();
    if (now - lastSave > 500) {
      lastSave = now;
      saveDB();
    }
  };

  Promise.resolve()
    .then(() => runBuild({ project, prompt, type, provider, log, saveDB, projectFilesDir }))
    .then(() => {
      if (project.status === 'building') project.status = 'done';
    })
    .catch((err) => {
      project.status = 'error';
      pushLog(project, 'error', `Build failed: ${err && err.message ? err.message : err}`);
    })
    .finally(() => {
      project.updatedAt = nowIso();
      saveDB();
    });
}

/** Deduct BUILD_COST or send 402. Returns true when charged. */
function chargeCredits(res, user, project) {
  if (typeof user.credits !== 'number' || user.credits < BUILD_COST) {
    res.status(402).json({
      error: 'Insufficient credits',
      credits: user.credits || 0,
      cost: BUILD_COST,
    });
    return false;
  }
  user.credits -= BUILD_COST;
  if (project) project.creditsSpent = (project.creditsSpent || 0) + BUILD_COST;
  return true;
}

function cleanName(value, fallback) {
  const name = typeof value === 'string' ? value.trim() : '';
  return (name || fallback || '').slice(0, MAX_NAME_CHARS);
}

function validPrompt(res, prompt) {
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    fail(res, 400, 'prompt is required');
    return false;
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    fail(res, 400, `prompt is too long (max ${MAX_PROMPT_CHARS} characters)`);
    return false;
  }
  return true;
}

/* ------------------------------ health ------------------------------ */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    mode: process.env.AI_API_KEY ? 'ai' : 'local-template',
    version,
  });
});

/* ------------------------------- auth ------------------------------- */

app.post('/api/auth/register', (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return fail(res, 400, 'Username must be 3-32 characters: letters, numbers, _ . -');
  }
  if (typeof password !== 'string' || password.length < 6) {
    return fail(res, 400, 'Password must be at least 6 characters');
  }
  const taken = db.users.some(
    (u) => !u.guest && u.username && u.username.toLowerCase() === username.toLowerCase()
  );
  if (taken) return fail(res, 409, 'Username is already taken');

  // Resolve the current session (guest auto-created). Converting the guest
  // record in place claims its projects and remaining credits.
  const user = currentUser(req, res);
  if (!user.guest) return fail(res, 400, 'Already logged in. Log out first to register another account.');

  user.username = username;
  user.passwordHash = hashPassword(password);
  user.guest = false;
  if (!user.plan) user.plan = 'free';
  saveDB();
  createSession(res, user.id);
  return res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return fail(res, 400, 'username and password are required');
  }
  const user = db.users.find(
    (u) => !u.guest && u.username && u.username.toLowerCase() === username.toLowerCase()
  );
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return fail(res, 401, 'Invalid username or password');
  }

  // Claim any guest projects from this browser into the account.
  if (hasSessionCookie(req)) {
    const guest = currentUser(req, res);
    if (guest.guest && guest.id !== user.id) {
      for (const project of db.projects) {
        if (project.ownerId === guest.id) project.ownerId = user.id;
      }
      db.users = db.users.filter((u) => u.id !== guest.id);
      for (const token of Object.keys(db.sessions)) {
        if (db.sessions[token].userId === guest.id) delete db.sessions[token];
      }
    }
  }

  createSession(res, user.id);
  return res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  clearSession(req, res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const user = currentUser(req, res);
  res.json({ user: publicUser(user) });
});

/* ----------------------------- projects ----------------------------- */

app.post('/api/projects', (req, res) => {
  const user = currentUser(req, res);
  const { name, type, prompt, provider } = req.body || {};
  if (!PROJECT_TYPES.has(type)) {
    return fail(res, 400, `type must be one of: ${[...PROJECT_TYPES].join(', ')}`);
  }
  if (!validPrompt(res, prompt)) return undefined;

  const project = {
    id: newId(),
    ownerId: user.id,
    name: cleanName(name, 'Untitled Project'),
    type,
    prompt: prompt.trim(),
    status: 'idle',
    creditsSpent: 0,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    logs: [],
    checkpoints: [],
  };
  if (!chargeCredits(res, user, project)) return undefined;

  db.projects.push(project);
  fs.mkdirSync(projectFilesDir(project.id), { recursive: true });
  saveDB();
  startBuild(project, project.prompt, project.type, provider);
  return res.status(201).json({ project: projectMeta(project) });
});

app.get('/api/projects', (req, res) => {
  const user = currentUser(req, res);
  const projects = db.projects
    .filter((p) => p.ownerId === user.id)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map(projectMeta);
  res.json({ projects });
});

app.get('/api/projects/:id', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return;
  res.json({ project: projectDetail(found.project) });
});

app.get('/api/projects/:id/logs', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return;
  res.json({ logs: found.project.logs || [], status: found.project.status });
});

app.get('/api/projects/:id/file', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return;
  const rel = req.query.path;
  const abs = resolveInside(projectFilesDir(found.project.id), rel);
  if (!abs || abs === path.resolve(projectFilesDir(found.project.id))) {
    return fail(res, 400, 'Invalid file path');
  }
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (_) {
    return fail(res, 404, 'File not found');
  }
  if (!stat.isFile()) return fail(res, 404, 'File not found');
  const content = fs.readFileSync(abs, 'utf8');
  return res.json({ path: rel, content });
});

app.put('/api/projects/:id/file', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { path: rel, content } = req.body || {};
  if (typeof content !== 'string') return fail(res, 400, 'content must be a string');
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    return fail(res, 413, 'File is too large (max 512KB)');
  }
  const filesDir = projectFilesDir(found.project.id);
  const abs = resolveInside(filesDir, rel);
  if (!abs || abs === path.resolve(filesDir)) return fail(res, 400, 'Invalid file path');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  found.project.updatedAt = nowIso();
  saveDB();
  return res.json({ ok: true, path: rel });
});

app.post('/api/projects/:id/generate', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { user, project } = found;
  const { prompt, type, provider } = req.body || {};
  if (!validPrompt(res, prompt)) return undefined;
  if (type !== undefined && !PROJECT_TYPES.has(type)) {
    return fail(res, 400, `type must be one of: ${[...PROJECT_TYPES].join(', ')}`);
  }
  if (project.status === 'building') return fail(res, 409, 'A build is already running');
  if (!chargeCredits(res, user, project)) return undefined;

  project.prompt = prompt.trim();
  if (type) project.type = type;
  project.updatedAt = nowIso();
  saveDB();
  startBuild(project, project.prompt, project.type, provider);
  return res.status(202).json({ project: projectMeta(project) });
});

app.post('/api/projects/:id/checkpoint', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { project } = found;
  if (project.status === 'building') return fail(res, 409, 'Wait for the build to finish');
  const label = cleanName(req.body && req.body.label, 'Checkpoint');
  const checkpoint = { id: newId(), label, createdAt: nowIso() };
  const dest = path.join(projectDir(project.id), 'checkpoints', checkpoint.id, 'files');
  copyDirSync(projectFilesDir(project.id), dest);
  if (!Array.isArray(project.checkpoints)) project.checkpoints = [];
  project.checkpoints.push(checkpoint);
  project.updatedAt = nowIso();
  saveDB();
  return res.status(201).json({ checkpoint });
});

app.post('/api/projects/:id/rollback', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { project } = found;
  if (project.status === 'building') return fail(res, 409, 'Wait for the build to finish');
  const checkpointId = req.body && req.body.checkpointId;
  const checkpoint = (project.checkpoints || []).find((c) => c.id === checkpointId);
  if (!checkpoint) return fail(res, 404, 'Checkpoint not found');
  const src = path.join(projectDir(project.id), 'checkpoints', checkpoint.id, 'files');
  if (!fs.existsSync(src)) return fail(res, 404, 'Checkpoint files are missing');
  const filesDir = projectFilesDir(project.id);
  fs.rmSync(filesDir, { recursive: true, force: true });
  copyDirSync(src, filesDir);
  project.updatedAt = nowIso();
  pushLog(project, 'info', `Rolled back to checkpoint "${checkpoint.label}".`);
  saveDB();
  return res.json({ ok: true, project: projectDetail(project) });
});

app.delete('/api/projects/:id', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { project } = found;
  if (project.status === 'building') return fail(res, 409, 'Wait for the build to finish');
  db.projects = db.projects.filter((p) => p.id !== project.id);
  fs.rmSync(projectDir(project.id), { recursive: true, force: true });
  saveDB();
  return res.json({ ok: true });
});

app.post('/api/projects/:id/rename', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const name = cleanName(req.body && req.body.name, '');
  if (!name) return fail(res, 400, 'name is required');
  found.project.name = name;
  found.project.updatedAt = nowIso();
  saveDB();
  return res.json({ project: projectMeta(found.project) });
});

app.post('/api/projects/:id/duplicate', (req, res) => {
  const found = ownedProject(req, res);
  if (!found) return undefined;
  const { user, project } = found;
  if (project.status === 'building') return fail(res, 409, 'Wait for the build to finish');
  const copy = {
    id: newId(),
    ownerId: user.id,
    name: cleanName(`${project.name} copy`, 'Untitled Project copy'),
    type: project.type,
    prompt: project.prompt,
    status: 'idle',
    creditsSpent: 0,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    logs: [],
    checkpoints: [],
  };
  db.projects.push(copy);
  copyDirSync(projectFilesDir(project.id), projectFilesDir(copy.id));
  saveDB();
  return res.status(201).json({ project: projectMeta(copy) });
});

app.get('/api/projects/:id/download', async (req, res, next) => {
  const found = ownedProject(req, res);
  if (!found) return;
  const { project } = found;
  try {
    const zip = await createZip(projectFilesDir(project.id));
    const slug =
      project.name.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.zip"`);
    res.setHeader('Content-Length', zip.length);
    res.send(zip);
  } catch (err) {
    next(err);
  }
});

/* ------------------------- plans & credits -------------------------- */

app.get('/api/plans', (req, res) => {
  res.json({
    plans: [
      {
        id: 'free',
        name: 'Free',
        price: 0,
        currency: 'INR',
        credits: 100,
        features: [
          '100 starter credits',
          'All 5 project types',
          '10 credits per generation',
          'Checkpoints, rollback and zip download',
        ],
      },
      {
        id: 'pro',
        name: 'Pro',
        price: 499,
        currency: 'INR',
        credits: 1000,
        features: [
          '1,000 credits',
          'All 5 project types',
          '10 credits per generation',
          'Checkpoints, rollback and zip download',
          'Priority support',
        ],
      },
    ],
  });
});

app.post('/api/credits/reset', (req, res) => {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey || req.get('x-admin-key') !== adminKey) {
    return fail(res, 403, 'Forbidden');
  }
  const { username, credits } = req.body || {};
  if (typeof username !== 'string' || !Number.isInteger(credits) || credits < 0) {
    return fail(res, 400, 'username and a non-negative integer credits are required');
  }
  const user = db.users.find(
    (u) => u.username && u.username.toLowerCase() === username.toLowerCase()
  );
  if (!user) return fail(res, 404, 'User not found');
  user.credits = credits;
  saveDB();
  return res.json({ user: publicUser(user) });
});

/* ------------------------- static + fallback ------------------------ */

app.use('/api', (req, res) => fail(res, 404, 'API route not found'));

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));
app.get('*', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'), (err) => {
    if (err && !res.headersSent) res.status(404).type('text').send('Not found');
  });
});

/* --------------------------- error handler -------------------------- */

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return fail(res, 413, 'Request body is too large (max 1MB)');
  }
  if (err && err.type === 'entity.parse.failed') {
    return fail(res, 400, 'Invalid JSON body');
  }
  console.error('[server]', err);
  return fail(res, 500, 'Internal server error');
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(
      `Its2Pawan AI Builder v${version} listening on http://localhost:${PORT} ` +
        `(mode: ${process.env.AI_API_KEY ? 'ai' : 'local-template'})`
    );
  });
}

module.exports = app;
