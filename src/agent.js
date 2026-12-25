'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { aiConfigured, generateWithAI, sanitizePath } = require('./ai');

const MAX_FIX_RETRIES = 3;

function makeLogger(project, log) {
  return async function emit(msg) {
    const line = String(msg);
    try {
      if (typeof log === 'function') {
        if (log.length === 1) await log(line);
        else await log(project, line);
      } else {
        if (!Array.isArray(project.logs)) project.logs = [];
        project.logs.push({ at: new Date().toISOString(), message: line });
      }
    } catch {
      // Logging must never break the build.
      try {
        if (!Array.isArray(project.logs)) project.logs = [];
        project.logs.push({ at: new Date().toISOString(), message: line });
      } catch {}
    }
  };
}

async function persist(project, saveDB) {
  project.updatedAt = new Date().toISOString();
  if (typeof saveDB === 'function') {
    try { await saveDB(); } catch {}
  }
}

function clearDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

function writeFiles(filesDir, files) {
  clearDir(filesDir);
  const base = path.resolve(filesDir);
  let written = 0;
  for (const f of files || []) {
    const safe = sanitizePath(f && f.path);
    if (!safe || typeof f.content !== 'string') continue;
    const dest = path.resolve(base, safe);
    if (dest !== base && !dest.startsWith(base + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
    written++;
  }
  if (!written) throw new Error('No valid files to write');
  return written;
}

function copyRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyRecursive(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

async function createCheckpoint(project, filesDir, projectFilesDir, emit, saveDB) {
  const projectDir = path.dirname(projectFilesDir(project.id));
  const cid = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const dest = path.join(projectDir, 'checkpoints', cid, 'files');
  copyRecursive(filesDir, dest);
  if (!Array.isArray(project.checkpoints)) project.checkpoints = [];
  const meta = { id: cid, label: 'Auto checkpoint', createdAt: new Date().toISOString() };
  project.checkpoints.push(meta);
  await emit(`Checkpoint created: ${cid} (Auto checkpoint)`);
  await persist(project, saveDB);
  return meta;
}

async function generateFiles({ useAI, type, name, prompt, errors, emit }) {
  if (useAI) {
    try {
      return await generateWithAI({ type, name, prompt, errors });
    } catch (e) {
      await emit(`AI generation failed (${e && e.message ? e.message : e}) — falling back to local template`);
    }
  }
  // Lazy require so this module loads even before generators.js exists.
  const { generateProjectFiles } = require('./generators');
  return await generateProjectFiles({ type, name, prompt });
}

/**
 * runBuild({project,prompt,type,log,saveDB,projectFilesDir})
 * Autonomous loop. Never throws; failures set project.status='error'.
 */
async function runBuild({ project, prompt, type, provider, log, saveDB, projectFilesDir } = {}) {
  const emit = makeLogger(project || {}, log);
  try {
    if (!project || !project.id) throw new Error('runBuild: project with id is required');
    if (typeof projectFilesDir !== 'function') throw new Error('runBuild: projectFilesDir function is required');

    const buildType = String(type || project.type || 'website');
    const buildPrompt = String(prompt != null ? prompt : (project.prompt || ''));
    project.type = buildType;
    project.prompt = buildPrompt;
    project.status = 'building';
    await persist(project, saveDB);

    const summary = buildPrompt.length > 160 ? `${buildPrompt.slice(0, 160)}…` : buildPrompt;
    await emit(`Plan: build a ${buildType} project "${project.name || project.id}" — ${summary || '(no prompt)'}`);
    await persist(project, saveDB);

    const useAI = provider === 'local' ? false : aiConfigured();
    await emit(useAI ? 'Provider: AI provider' : provider === 'local' ? 'Provider: Local template mode — selected' : 'Provider: Local template mode — no AI key');
    await persist(project, saveDB);

    const filesDir = projectFilesDir(project.id);
    let errors = null;
    let lastValidation = null;

    for (let attempt = 0; attempt <= MAX_FIX_RETRIES; attempt++) {
      if (attempt === 0) {
        await emit('Generating files…');
      } else {
        await emit(useAI
          ? `Auto-fix retry ${attempt}/${MAX_FIX_RETRIES}: sending validation errors to AI…`
          : `Auto-fix retry ${attempt}/${MAX_FIX_RETRIES}: regenerating from local template…`);
      }
      await persist(project, saveDB);

      const files = await generateFiles({
        useAI, type: buildType, name: project.name, prompt: buildPrompt,
        errors: attempt > 0 ? errors : undefined, emit,
      });

      const written = writeFiles(filesDir, files);
      await emit(`Wrote ${written} file(s)`);
      await persist(project, saveDB);

      await emit('Validating project…');
      // Lazy require so this module loads even before validator.js exists.
      const { validateProject } = require('./validator');
      lastValidation = await validateProject({ type: buildType, filesDir, log: emit });
      const warnings = (lastValidation && lastValidation.warnings) || [];
      for (const w of warnings) await emit(`Warning: ${typeof w === 'string' ? w : JSON.stringify(w)}`);
      errors = (lastValidation && lastValidation.errors) || [];

      if (lastValidation && lastValidation.ok) {
        await emit('Validation passed');
        await persist(project, saveDB);
        break;
      }

      await emit(`Validation failed with ${errors.length} error(s): ${errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('; ')}`);
      await persist(project, saveDB);

      if (attempt === MAX_FIX_RETRIES) {
        throw new Error(`Validation still failing after ${MAX_FIX_RETRIES} auto-fix retries: ${errors.join('; ')}`);
      }
    }

    try {
      await createCheckpoint(project, filesDir, projectFilesDir, emit, saveDB);
    } catch (e) {
      await emit(`Warning: checkpoint failed (${e && e.message ? e.message : e})`);
    }

    project.status = 'done';
    await emit('Build done');
    await persist(project, saveDB);
    return project;
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    try {
      if (project) {
        project.status = 'error';
        await emit(`Build error: ${message}`);
        await persist(project, saveDB);
      }
    } catch {}
    return project;
  }
}

module.exports = { runBuild };
