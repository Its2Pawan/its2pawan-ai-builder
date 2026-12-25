'use strict';

const MAX_FILES = 60;
const MAX_FILE_BYTES = 200 * 1024;      // 200 KB per file
const MAX_TOTAL_BYTES = 2 * 1024 * 1024; // 2 MB total
const TIMEOUT_MS = 120000;

function aiConfigured() {
  return Boolean(process.env.AI_API_KEY && String(process.env.AI_API_KEY).trim());
}

function baseUrl() {
  return String(process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
}
function model() {
  return String(process.env.AI_MODEL || 'gpt-4o-mini');
}

function sanitizePath(p) {
  if (typeof p !== 'string') return null;
  let s = p.trim().replace(/\\/g, '/');
  if (!s) return null;
  if (s.startsWith('/') || /^[a-zA-Z]:/.test(s)) return null; // absolute
  // strip leading ./
  while (s.startsWith('./')) s = s.slice(2);
  const parts = s.split('/').filter((x) => x !== '' && x !== '.');
  if (!parts.length) return null;
  if (parts.some((x) => x === '..')) return null;
  // block node_modules / .git segments
  if (parts.some((x) => x === 'node_modules' || x === '.git')) return null;
  return parts.join('/');
}

function stripCodeFence(text) {
  let t = String(text || '').trim();
  // ```json ... ``` or ``` ... ```
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  return t;
}

function extractJson(text) {
  const t = stripCodeFence(text);
  try { return JSON.parse(t); } catch {}
  // find first { ... last }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch {}
  }
  // bare array fallback
  const aStart = t.indexOf('[');
  const aEnd = t.lastIndexOf(']');
  if (aStart >= 0 && aEnd > aStart) {
    try { return { files: JSON.parse(t.slice(aStart, aEnd + 1)) }; } catch {}
  }
  throw new Error('AI response was not valid JSON');
}

function validateFiles(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.files) ? raw.files : null);
  if (!list) throw new Error('AI JSON missing files array');
  if (!list.length) throw new Error('AI returned no files');
  if (list.length > MAX_FILES) throw new Error(`AI returned too many files (${list.length} > ${MAX_FILES})`);

  const seen = new Set();
  const out = [];
  let total = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const safe = sanitizePath(item.path);
    if (!safe) continue;
    if (seen.has(safe)) continue;
    if (typeof item.content !== 'string') continue;
    const bytes = Buffer.byteLength(item.content, 'utf8');
    if (bytes > MAX_FILE_BYTES) throw new Error(`File too large: ${safe} (${bytes} bytes)`);
    total += bytes;
    if (total > MAX_TOTAL_BYTES) throw new Error('AI project total size exceeds limit');
    seen.add(safe);
    out.push({ path: safe, content: item.content });
  }
  if (!out.length) throw new Error('AI returned no valid files after sanitizing paths');
  return out;
}

const TYPE_HINTS = {
  website: 'A static website: index.html, style.css, script.js (plus extra pages/assets as needed). No build step, works by opening index.html / static server.',
  'discord-bot': 'A Discord bot in Node.js (CommonJS): package.json, index.js, .env.example, README.md with setup. Use discord.js v14 style if needed.',
  'minecraft-plugin': 'A Minecraft Paper/Spigot plugin: pom.xml or build.gradle, plugin.yml, Java source under src/main/java/... with a main class extending JavaPlugin.',
  api: 'A REST API in Node.js (CommonJS, zero or minimal deps preferred): package.json, index.js/server.js, README.md with endpoints.',
  app: 'A web app: index.html, style.css, script.js, README.md. Works without a build step unless package.json clearly defines start.',
};

async function generateWithAI({ type, name, prompt, errors } = {}) {
  if (!aiConfigured()) throw new Error('AI_API_KEY not configured');
  const typeKey = String(type || 'website').toLowerCase();
  const hint = TYPE_HINTS[typeKey] || `A complete working project of type "${typeKey}".`;
  const isFix = Array.isArray(errors) && errors.length > 0;

  const system = [
    'You are an autonomous project builder. Return ONLY valid JSON, no markdown, no explanation.',
    'Exact shape: {"files":[{"path":"relative/path.ext","content":"full file content"}]}',
    'Rules:',
    '- Complete, working project, not snippets or placeholders. No TODO stubs for core features.',
    '- Paths must be relative, use forward slashes, never contain ".." or start with "/".',
    '- Include README.md with how to run.',
    `- Project type guidance: ${hint}`,
    `- Max ${MAX_FILES} files.`,
  ].join('\n');

  let user;
  if (isFix) {
    user = [
      `Fix this ${typeKey} project named "${name || 'project'}".`,
      `Original request: ${prompt || ''}`,
      'Validation errors to fix:',
      ...errors.map((e, i) => `${i + 1}. ${typeof e === 'string' ? e : JSON.stringify(e)}`),
      'Return the COMPLETE corrected project as ONLY JSON {"files":[...]} with every file needed to run.',
    ].join('\n');
  } else {
    user = [
      `Build a complete ${typeKey} project named "${name || 'project'}".`,
      `Request: ${prompt || ''}`,
      'Return ONLY JSON {"files":[{"path":"...","content":"..."}]}.',
    ].join('\n');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: model(),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.4,
      }),
      signal: controller.signal,
    });
  } catch (e) {
    throw new Error(`AI request failed: ${e && e.message ? e.message : e}`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    let body = '';
    try { body = (await res.text()).slice(0, 500); } catch {}
    throw new Error(`AI provider error ${res.status}: ${body}`);
  }

  let data;
  try { data = await res.json(); } catch { throw new Error('AI provider returned non-JSON response'); }
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : null;
  if (typeof content !== 'string' || !content.trim()) throw new Error('AI provider returned empty content');

  return validateFiles(extractJson(content));
}

module.exports = { aiConfigured, generateWithAI, sanitizePath };
