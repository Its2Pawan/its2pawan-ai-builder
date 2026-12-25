'use strict';
/**
 * Its2Pawan AI Builder — project validator.
 * validateProject({ type, filesDir, log }) -> { ok, errors: [], warnings: [] }
 *
 * Security: only a fixed allowlist of commands is ever executed, always via
 * execFileSync with an argument array (no shell, no string interpolation):
 *   - node --check <file.js>          (current Node binary)
 *   - python3 -m py_compile bot.py    (only for discord-py)
 * Everything else is pure filesystem / content inspection.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const TYPE_ALIASES = {
  'paper-plugin': 'paper-plugin', paper: 'paper-plugin', minecraft: 'paper-plugin',
  'discord-js': 'discord-js', discordjs: 'discord-js', 'discord.js': 'discord-js',
  'discord-py': 'discord-py', discordpy: 'discord-py', 'discord.py': 'discord-py',
  'web-app': 'web-app', web: 'web-app', website: 'web-app',
  'chrome-extension': 'chrome-extension', chrome: 'chrome-extension', extension: 'chrome-extension',
};

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', 'target']);

function makeLogger(log) {
  if (typeof log === 'function') return (msg) => { try { log(msg); } catch { /* ignore */ } };
  if (Array.isArray(log)) return (msg) => log.push(msg);
  return () => {};
}

/** Recursively list files under dir, as paths relative to dir (posix separators). */
function listFiles(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) listFiles(path.join(dir, entry.name), base, out);
    } else if (entry.isFile()) {
      out.push(path.relative(base, path.join(dir, entry.name)).split(path.sep).join('/'));
    }
  }
  return out;
}

function readSafe(absPath) {
  try { return fs.readFileSync(absPath, 'utf8'); } catch { return null; }
}

/** Run an allowlisted command; returns { ok, output, missing }. */
function runAllowlisted(file, args, extraEnv) {
  try {
    const output = execFileSync(file, args, {
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    });
    return { ok: true, output: String(output || ''), missing: false };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, output: '', missing: true };
    const output = [err.stdout, err.stderr].filter(Boolean).join('\n').trim();
    return { ok: false, output: output || String(err.message || err), missing: false };
  }
}

function checkJsFiles(filesDir, files, errors, log) {
  const jsFiles = files.filter((f) => f.toLowerCase().endsWith('.js'));
  if (jsFiles.length === 0) {
    errors.push('No .js files found to syntax-check.');
    return;
  }
  for (const rel of jsFiles) {
    const res = runAllowlisted(process.execPath, ['--check', path.join(filesDir, rel)]);
    if (res.ok) {
      log('node --check OK: ' + rel);
    } else {
      errors.push('Syntax error in ' + rel + ': ' + res.output.split('\n').slice(0, 6).join(' | '));
      log('node --check FAILED: ' + rel);
    }
  }
}

/** Rough brace balance, ignoring strings and comments. */
function braceBalance(source) {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
  let depth = 0;
  for (const ch of stripped) {
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    if (depth < 0) return depth;
  }
  return depth;
}

function validatePaper(filesDir, files, errors, warnings, log) {
  log('Paper plugin: structure validation only — full compile needs Maven + Paper API (javac alone cannot resolve Paper dependencies), so javac is not run.');

  const has = (rel) => files.includes(rel);
  if (!has('pom.xml')) errors.push('Missing pom.xml (Maven build file).');
  else {
    const pom = readSafe(path.join(filesDir, 'pom.xml')) || '';
    if (!pom.includes('paper-api')) warnings.push('pom.xml does not reference paper-api.');
    if (!/<java\.version>17<\/java\.version>|<release>17<\/release>|<source>17<\/source>/.test(pom)) {
      warnings.push('pom.xml does not declare Java 17.');
    }
  }

  const pluginYml = files.find((f) => f.endsWith('plugin.yml'));
  if (!pluginYml) {
    errors.push('Missing plugin.yml (expected under src/main/resources/).');
  } else {
    const yml = readSafe(path.join(filesDir, pluginYml)) || '';
    if (!/^name:\s*\S+/m.test(yml)) errors.push('plugin.yml is missing a name field.');
    if (!/^main:\s*\S+/m.test(yml)) errors.push('plugin.yml is missing a main class field.');
    if (!/^commands:/m.test(yml)) warnings.push('plugin.yml declares no commands.');
    log('plugin.yml found: ' + pluginYml);
  }

  const mainJava = files.find((f) => /(^|\/)Main\.java$/.test(f));
  if (!mainJava) {
    errors.push('Missing Main.java (expected under src/main/java/com/its2pawan/<slug>/).');
  } else {
    const src = readSafe(path.join(filesDir, mainJava)) || '';
    if (!/extends\s+JavaPlugin/.test(src)) errors.push('Main.java does not extend JavaPlugin.');
    if (!/onEnable\s*\(/.test(src)) warnings.push('Main.java has no onEnable() method.');
    if (!/^package\s+[\w.]+;/m.test(src)) errors.push('Main.java is missing a package declaration.');
    log('Main.java found: ' + mainJava);
  }

  for (const rel of files.filter((f) => f.endsWith('.java'))) {
    const src = readSafe(path.join(filesDir, rel)) || '';
    const depth = braceBalance(src);
    if (depth !== 0) {
      errors.push('Unbalanced braces in ' + rel + ' (depth ' + depth + ').');
    } else {
      log('Brace balance OK: ' + rel);
    }
  }
}

function validateDiscordJs(filesDir, files, errors, warnings, log) {
  if (!files.includes('src/index.js')) errors.push('Missing src/index.js entry point.');
  if (!files.includes('package.json')) {
    errors.push('Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(readSafe(path.join(filesDir, 'package.json')));
      if (!pkg.dependencies || !pkg.dependencies['discord.js']) {
        warnings.push('package.json does not list discord.js as a dependency.');
      }
    } catch (err) {
      errors.push('package.json is not valid JSON: ' + err.message);
    }
  }
  if (!files.includes('.env.example')) warnings.push('Missing .env.example (token template).');
  checkJsFiles(filesDir, files, errors, log);
}

function validateDiscordPy(filesDir, files, errors, warnings, log) {
  if (!files.includes('bot.py')) {
    errors.push('Missing bot.py entry point.');
    return;
  }
  if (!files.includes('requirements.txt')) {
    warnings.push('Missing requirements.txt.');
  } else {
    const req = readSafe(path.join(filesDir, 'requirements.txt')) || '';
    if (!/discord\.py/.test(req)) warnings.push('requirements.txt does not list discord.py.');
  }
  if (!files.includes('.env.example')) warnings.push('Missing .env.example (token template).');

  // PYTHONPYCACHEPREFIX keeps __pycache__ out of the project folder.
  const res = runAllowlisted(
    'python3',
    ['-m', 'py_compile', path.join(filesDir, 'bot.py')],
    { PYTHONPYCACHEPREFIX: path.join(os.tmpdir(), 'its2pawan-ai-builder-pycache') },
  );
  if (res.missing) {
    warnings.push('python3 not found on this machine — bot.py syntax was not checked.');
    log('python3 missing; skipped py_compile for bot.py.');
  } else if (res.ok) {
    log('python3 -m py_compile OK: bot.py');
  } else {
    errors.push('Python syntax error in bot.py: ' + res.output.split('\n').slice(0, 6).join(' | '));
    log('python3 -m py_compile FAILED: bot.py');
  }
}

function validateWebApp(filesDir, files, errors, warnings, log) {
  if (!files.includes('index.html')) {
    errors.push('Missing index.html.');
    return;
  }
  const html = readSafe(path.join(filesDir, 'index.html')) || '';
  if (!/<!DOCTYPE html>/i.test(html)) warnings.push('index.html has no <!DOCTYPE html>.');
  if (!/<html[\s>]/i.test(html) || !/<\/html>/i.test(html)) errors.push('index.html is missing <html>…</html> tags.');
  if (!/<body[\s>]/i.test(html) || !/<\/body>/i.test(html)) errors.push('index.html is missing <body>…</body> tags.');
  if (!/<title>[^<]+<\/title>/i.test(html)) warnings.push('index.html has no <title>.');
  if (!files.includes('style.css')) warnings.push('Missing style.css.');
  if (!files.includes('script.js')) warnings.push('Missing script.js.');
  log('index.html structure checked (' + html.length + ' bytes).');
}

function validateChromeExtension(filesDir, files, errors, warnings, log) {
  if (!files.includes('manifest.json')) {
    errors.push('Missing manifest.json.');
    return;
  }
  let manifest;
  try {
    manifest = JSON.parse(readSafe(path.join(filesDir, 'manifest.json')));
  } catch (err) {
    errors.push('manifest.json is not valid JSON: ' + err.message);
    return;
  }
  if (manifest.manifest_version !== 3) {
    errors.push('manifest.json manifest_version must be 3 (got ' + JSON.stringify(manifest.manifest_version) + ').');
  }
  if (!manifest.name) errors.push('manifest.json is missing required field: name.');
  if (!manifest.version) errors.push('manifest.json is missing required field: version.');
  if (!manifest.description) warnings.push('manifest.json has no description.');

  const popup = manifest.action && manifest.action.default_popup;
  if (!popup) warnings.push('manifest.json declares no action.default_popup.');
  else if (!files.includes(popup)) errors.push('Popup file declared in manifest.json not found: ' + popup);

  const worker = manifest.background && manifest.background.service_worker;
  if (worker && !files.includes(worker)) {
    errors.push('Background service worker declared in manifest.json not found: ' + worker);
  }
  log('manifest.json parsed: ' + (manifest.name || '(unnamed)') + ' v' + (manifest.version || '?'));
  checkJsFiles(filesDir, files, errors, log);
}

const VALIDATORS = {
  'paper-plugin': validatePaper,
  'discord-js': validateDiscordJs,
  'discord-py': validateDiscordPy,
  'web-app': validateWebApp,
  'chrome-extension': validateChromeExtension,
};

function validateProject({ type, filesDir, log } = {}) {
  const errors = [];
  const warnings = [];
  const emit = makeLogger(log);

  const normalized = TYPE_ALIASES[String(type == null ? '' : type).toLowerCase().trim()] || null;
  if (!normalized) {
    errors.push('Unknown project type: ' + JSON.stringify(type) +
      '. Supported: ' + Object.keys(VALIDATORS).join(', '));
    return { ok: false, errors, warnings };
  }
  if (!filesDir || !fs.existsSync(filesDir) || !fs.statSync(filesDir).isDirectory()) {
    errors.push('Project directory not found: ' + String(filesDir));
    return { ok: false, errors, warnings };
  }

  const files = listFiles(filesDir);
  emit('Validating ' + normalized + ' project at ' + filesDir + ' (' + files.length + ' files).');
  if (files.length === 0) errors.push('Project directory is empty.');
  if (!files.includes('README.md')) warnings.push('Missing README.md.');

  VALIDATORS[normalized](filesDir, files, errors, warnings, emit);

  const ok = errors.length === 0;
  emit('Validation ' + (ok ? 'passed' : 'FAILED') +
    ' — ' + errors.length + ' error(s), ' + warnings.length + ' warning(s).');
  return { ok, errors, warnings };
}

module.exports = { validateProject };
