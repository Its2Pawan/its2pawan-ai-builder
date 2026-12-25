'use strict';

/* ============================================================
   Its2Pawan AI Builder — end-to-end smoke test
   Run:  node scripts/test.js

   Boots the server as a child process on a fixed test port with
   a throwaway DATA_DIR, then drives the real HTTP API with a
   manual cookie jar:
     register -> generate discord-js -> poll done -> files check
     -> read file -> checkpoint -> modify -> rollback -> verify
     -> download zip (PK magic) -> generate web-app
     -> credits decreased check
   Prints PASS/FAIL per step and exits non-zero on any failure.

   Written with dynamic import() only, so it runs whether the
   project package.json is CommonJS or "type": "module".
   ============================================================ */

const TEST_PORT = 4599;
const BASE = 'http://127.0.0.1:' + TEST_PORT;

let passed = 0;
let failed = 0;
const failures = [];

function pass(step, detail) {
  passed += 1;
  console.log('PASS  ' + step + (detail ? ' — ' + detail : ''));
}

function fail(step, detail) {
  failed += 1;
  failures.push(step + (detail ? ': ' + detail : ''));
  console.log('FAIL  ' + step + (detail ? ' — ' + detail : ''));
}

function check(step, condition, detail) {
  if (condition) pass(step, detail);
  else fail(step, detail);
  return Boolean(condition);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------- tiny HTTP client with a manual cookie jar ---------- */

const cookieJar = new Map(); // name -> value

function storeCookies(res) {
  let raw = [];
  if (typeof res.headers.getSetCookie === 'function') {
    raw = res.headers.getSetCookie();
  } else if (res.headers.get('set-cookie')) {
    raw = [res.headers.get('set-cookie')];
  }
  for (const header of raw) {
    const pair = String(header).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) {
      cookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
}

function cookieHeader() {
  return Array.from(cookieJar.entries())
    .map(([name, value]) => name + '=' + value)
    .join('; ');
}

async function request(path, options) {
  const opts = Object.assign({ method: 'GET', headers: {} }, options || {});
  if (cookieJar.size) opts.headers.Cookie = cookieHeader();
  if (opts.body !== undefined && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(BASE + path, opts);
  storeCookies(res);
  return res;
}

async function requestJson(path, options) {
  const res = await request(path, options);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = { raw: text }; }
  return { status: res.status, ok: res.ok, data };
}

/* ---------- shape helpers (tolerate string/object variants) ---------- */

function filePaths(project) {
  if (!project || !Array.isArray(project.files)) return [];
  return project.files
    .map((f) => (typeof f === 'string' ? f : f && (f.path || f.name || f.file)))
    .filter(Boolean);
}

const DONE = ['done', 'completed', 'complete', 'ready', 'success', 'finished'];
const ERRORED = ['error', 'failed', 'failure'];
const NOT_STARTED = ['idle', 'created', 'draft', 'empty', 'new'];

/* Create a project, start generation if creation alone did not,
   then poll logs/project until status is done or error. */
async function generateAndWait(name, type, prompt, timeoutMs) {
  const created = await requestJson('/api/projects', {
    method: 'POST',
    body: { name, type, prompt },
  });
  if (!created.ok || !created.data || !(created.data.project || created.data).id) {
    throw new Error(
      'POST /api/projects -> ' + created.status + ' ' + JSON.stringify(created.data)
    );
  }
  const project = created.data.project || created.data;

  if (NOT_STARTED.includes(String(project.status || '').toLowerCase())) {
    const started = await requestJson('/api/projects/' + project.id + '/generate', {
      method: 'POST',
      body: { prompt, type },
    });
    if (!started.ok) {
      throw new Error(
        'POST /generate -> ' + started.status + ' ' + JSON.stringify(started.data)
      );
    }
  }

  const deadline = Date.now() + (timeoutMs || 60000);
  let lastStatus = String(project.status || '');
  while (Date.now() < deadline) {
    const logsRes = await requestJson('/api/projects/' + project.id + '/logs');
    if (logsRes.ok && logsRes.data && logsRes.data.status) {
      lastStatus = String(logsRes.data.status).toLowerCase();
    } else {
      const projRes = await requestJson('/api/projects/' + project.id);
      if (projRes.ok && projRes.data) {
        lastStatus = String((projRes.data.project || projRes.data).status || '').toLowerCase();
      }
    }
    if (DONE.includes(lastStatus)) {
      const finalRes = await requestJson('/api/projects/' + project.id);
      return {
        id: project.id,
        status: lastStatus,
        project: finalRes.ok ? (finalRes.data.project || finalRes.data) : project,
      };
    }
    if (ERRORED.includes(lastStatus)) {
      throw new Error('generation ended with status "' + lastStatus + '"');
    }
    await sleep(500);
  }
  throw new Error('timed out waiting for generation (last status: "' + lastStatus + '")');
}

/* ---------- main ---------- */

async function main() {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { spawn } = await import('node:child_process');

  /* Project root = parent of scripts/ (works from any cwd).
     process.argv[1] is this script's path in both CJS and ESM,
     unlike import.meta which is a syntax error under CommonJS. */
  const scriptPath = process.argv[1]
    ? path.resolve(process.argv[1])
    : path.join(process.cwd(), 'scripts', 'test.js');
  const root = path.resolve(path.dirname(scriptPath), '..');

  /* Find the server entry point: package.json "main" first,
     then the usual suspects. */
  const candidates = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.main) candidates.push(pkg.main);
  } catch (_) { /* no package.json yet — fall through to guesses */ }
  candidates.push('server.js', 'src/server.js', 'index.js', 'src/index.js', 'app.js', 'src/app.js');
  const entry = candidates.find((candidate) => fs.existsSync(path.join(root, candidate)));

  if (!entry) {
    fail('server entry point found', 'looked for: ' + candidates.join(', '));
    return 1;
  }
  pass('server entry point found', entry);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'its2pawan-ai-builder-test-'));
  console.log('      DATA_DIR=' + dataDir + '  PORT=' + TEST_PORT);

  const child = spawn(process.execPath, [path.join(root, entry)], {
    cwd: root,
    env: Object.assign({}, process.env, {
      PORT: String(TEST_PORT),
      DATA_DIR: dataDir,
      NODE_ENV: 'test',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverOutput = '';
  child.stdout.on('data', (chunk) => { serverOutput += chunk; });
  child.stderr.on('data', (chunk) => { serverOutput += chunk; });
  let childExited = null;
  child.on('exit', (code, signal) => { childExited = { code, signal }; });

  const cleanup = () => {
    if (!childExited) {
      try { child.kill('SIGTERM'); } catch (_) { /* already gone */ }
      setTimeout(() => {
        if (!childExited) {
          try { child.kill('SIGKILL'); } catch (_) { /* already gone */ }
        }
      }, 2000).unref();
    }
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  };

  try {
    /* --- wait for health --- */
    let healthy = false;
    let healthData = null;
    const healthDeadline = Date.now() + 20000;
    while (Date.now() < healthDeadline && !childExited) {
      try {
        const res = await requestJson('/api/health');
        if (res.ok && res.data && res.data.ok) {
          healthy = true;
          healthData = res.data;
          break;
        }
      } catch (_) { /* server not up yet */ }
      await sleep(300);
    }
    if (!check('server boots and /api/health is ok', healthy,
      healthy ? 'mode=' + (healthData.mode || '?')
        : 'child exited=' + JSON.stringify(childExited) + '\n' + serverOutput.trim())) {
      return 1;
    }

    /* --- register a fresh user --- */
    const username = 'testuser' + Date.now().toString(36);
    const password = 'Test-Password-123!';
    const registered = await requestJson('/api/auth/register', {
      method: 'POST',
      body: { username, password },
    });
    check('register user', registered.ok,
      'status=' + registered.status + ' user=' + username);
    check('session cookie stored', cookieJar.size > 0,
      cookieJar.size + ' cookie(s) in jar');

    const meBefore = await requestJson('/api/me');
    const userBefore = meBefore.data && (meBefore.data.user || meBefore.data);
    check('GET /api/me returns the registered user',
      meBefore.ok && userBefore && userBefore.username === username && !userBefore.guest,
      JSON.stringify(userBefore));
    const creditsBefore = userBefore ? Number(userBefore.credits) : NaN;
    check('starting credits are a number', Number.isFinite(creditsBefore),
      'credits=' + creditsBefore);

    /* --- generate a Discord JS bot --- */
    let bot = null;
    try {
      bot = await generateAndWait(
        'test-ping-bot',
        'discord-js',
        'ping and help commands wala bot',
        90000
      );
      pass('discord-js project generated', 'id=' + bot.id + ' status=' + bot.status);
    } catch (err) {
      fail('discord-js project generated', err.message);
    }

    let botFiles = [];
    if (bot) {
      botFiles = filePaths(bot.project);
      check('discord-js files include package.json',
        botFiles.includes('package.json'), botFiles.join(', '));
      check('discord-js files include src/index.js',
        botFiles.includes('src/index.js'), botFiles.join(', '));
    }

    /* --- read a generated file --- */
    let originalContent = null;
    if (bot) {
      const fileRes = await requestJson(
        '/api/projects/' + bot.id + '/file?path=' + encodeURIComponent('src/index.js')
      );
      originalContent = fileRes.data && fileRes.data.content;
      check('GET file src/index.js returns content',
        fileRes.ok && typeof originalContent === 'string' && originalContent.length > 0,
        'status=' + fileRes.status + ' bytes=' +
          (typeof originalContent === 'string' ? originalContent.length : 0));
    }

    /* --- checkpoint -> modify -> rollback -> content restored --- */
    if (bot && typeof originalContent === 'string') {
      const cpRes = await requestJson('/api/projects/' + bot.id + '/checkpoint', {
        method: 'POST',
        body: { label: 'test-checkpoint' },
      });
      let checkpointId = cpRes.data &&
        ((cpRes.data.checkpoint && cpRes.data.checkpoint.id) || cpRes.data.id);
      if (!checkpointId && cpRes.ok) {
        const projRes = await requestJson('/api/projects/' + bot.id);
        const checkpoints = (projRes.data &&
          (projRes.data.project || projRes.data).checkpoints) || [];
        const last = checkpoints[checkpoints.length - 1];
        checkpointId = last && (last.id || last._id);
      }
      check('checkpoint created', cpRes.ok && Boolean(checkpointId),
        'status=' + cpRes.status + ' checkpointId=' + checkpointId);

      const marker = '\n// TEST-MARKER-' + Date.now() + '\n';
      const putRes = await requestJson('/api/projects/' + bot.id + '/file', {
        method: 'PUT',
        body: { path: 'src/index.js', content: originalContent + marker },
      });
      check('file modified via PUT', putRes.ok, 'status=' + putRes.status);

      const modifiedRes = await requestJson(
        '/api/projects/' + bot.id + '/file?path=' + encodeURIComponent('src/index.js')
      );
      check('modified content is served back',
        Boolean(modifiedRes.data) &&
          String(modifiedRes.data.content || '').includes('TEST-MARKER-'),
        'status=' + modifiedRes.status);

      if (checkpointId) {
        const rollbackRes = await requestJson('/api/projects/' + bot.id + '/rollback', {
          method: 'POST',
          body: { checkpointId },
        });
        check('rollback accepted', rollbackRes.ok, 'status=' + rollbackRes.status);

        const restoredRes = await requestJson(
          '/api/projects/' + bot.id + '/file?path=' + encodeURIComponent('src/index.js')
        );
        const restored = restoredRes.data && restoredRes.data.content;
        check('rollback restored original content',
          restored === originalContent,
          restored === originalContent
            ? 'byte-for-byte match'
            : 'content differs after rollback');
      }
    }

    /* --- download zip, verify PK magic bytes --- */
    if (bot) {
      const downloadRes = await request('/api/projects/' + bot.id + '/download');
      const buffer = Buffer.from(await downloadRes.arrayBuffer());
      check('download returns a zip (PK magic bytes)',
        downloadRes.ok && buffer.length > 2 && buffer[0] === 0x50 && buffer[1] === 0x4b,
        'status=' + downloadRes.status + ' bytes=' + buffer.length +
          ' magic=' + buffer.slice(0, 2).toString('latin1'));
    }

    /* --- generate a web app too --- */
    try {
      const web = await generateAndWait(
        'test-web-app',
        'web-app',
        'ek simple portfolio website with dark theme and contact section',
        90000
      );
      const webFiles = filePaths(web.project);
      pass('web-app project generated', 'id=' + web.id + ' status=' + web.status);
      check('web-app project has files', webFiles.length > 0, webFiles.join(', '));
    } catch (err) {
      fail('web-app project generated', err.message);
    }

    /* --- credits must have decreased --- */
    const meAfter = await requestJson('/api/me');
    const userAfter = meAfter.data && (meAfter.data.user || meAfter.data);
    const creditsAfter = userAfter ? Number(userAfter.credits) : NaN;
    check('credits decreased after generations',
      Number.isFinite(creditsBefore) && Number.isFinite(creditsAfter) &&
        creditsAfter < creditsBefore,
      creditsBefore + ' -> ' + creditsAfter);

    return failed === 0 ? 0 : 1;
  } catch (err) {
    fail('unexpected test error', err && err.stack ? err.stack : String(err));
    if (serverOutput.trim()) {
      console.log('--- server output ---\n' + serverOutput.trim());
    }
    return 1;
  } finally {
    cleanup();
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failures.length) {
      console.log('Failures:');
      failures.forEach((failure) => console.log('  - ' + failure));
    }
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    console.error('FAIL  test runner crashed —', err);
    process.exitCode = 1;
  });
