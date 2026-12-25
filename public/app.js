'use strict';

/* ============================================================
   Its2Pawan AI Builder — frontend
   Vanilla JS, no dependencies. Talks to the /api/* contract:
     GET  /api/health | /api/me | /api/plans | /api/projects
     POST /api/auth/register | /api/auth/login | /api/auth/logout
     POST /api/projects | /api/projects/:id/generate
     GET  /api/projects/:id | /api/projects/:id/logs
     GET|PUT /api/projects/:id/file?path=
     POST /api/projects/:id/checkpoint | /rollback | /rename | /duplicate
     DELETE /api/projects/:id | GET /api/projects/:id/download
   ============================================================ */

const PROJECT_TYPES = [
  'paper-plugin',
  'discord-js',
  'discord-py',
  'web-app',
  'chrome-extension',
];

const DONE_STATUSES = ['done', 'completed', 'complete', 'ready', 'success', 'finished'];
const ERROR_STATUSES = ['error', 'failed', 'failure'];
const RUNNING_STATUSES = ['running', 'generating', 'building', 'queued', 'pending', 'processing', 'in-progress'];
/* Statuses that mean "created but generation has not started yet".
   If a freshly created project reports one of these, we kick off
   POST /generate ourselves; otherwise the server already started. */
const NOT_STARTED_STATUSES = ['idle', 'created', 'draft', 'empty', 'new'];

const state = {
  user: null,               // { username, credits, plan, guest }
  mode: null,               // server mode from /api/health
  projects: [],
  plans: [],
  selectedType: 'paper-plugin',
  currentProject: null,     // full project object incl. files + checkpoints
  openTabs: new Map(),      // path -> { path, content, dirty }
  activeFile: null,
  authMode: 'login',        // 'login' | 'register'
  generating: false,
  pollTimer: null,
  toastTimer: null,
};

/* ---------- DOM helpers ---------- */

const $ = (id) => document.getElementById(id);

const els = {};
function cacheElements() {
  [
    'modeBadge', 'creditsBadge', 'userBadge',
    'loginBtn', 'registerBtn', 'logoutBtn',
    'landing', 'plansGrid', 'workspace',
    'projectList', 'newProjectBtn',
    'promptInput', 'projectName', 'typeSelect', 'providerSelect', 'generateBtn',
    'buildStatus', 'buildLog',
    'fileTree', 'editorTabs', 'codeEditor', 'lineNumbers',
    'saveFileBtn', 'currentFileLabel',
    'checkpointBtn', 'downloadBtn', 'renameBtn', 'duplicateBtn', 'deleteBtn',
    'checkpointList',
    'authModal', 'authTitle', 'authUsername', 'authPassword',
    'authSubmit', 'authClose', 'authError',
    'toast',
  ].forEach((id) => { els[id] = $(id); });
  els.promptForm = $('promptForm');
  els.authForm = $('authForm');
  els.typeCards = Array.from(document.querySelectorAll('[data-type]'));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function show(node) { if (node) node.classList.remove('hidden'); }
function hide(node) { if (node) node.classList.add('hidden'); }

/* ---------- Toast ---------- */

function toast(message, kind) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.className = 'toast' + (kind ? ' toast-' + kind : '');
  show(els.toast);
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => hide(els.toast), 4200);
}

/* ---------- API layer ---------- */

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, options) {
  const opts = Object.assign({ credentials: 'same-origin', headers: {} }, options || {});
  if (opts.body !== undefined && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (networkErr) {
    throw new ApiError('Network error — server tak nahi pahuncha. Dobara try karo.', 0);
  }
  let data = null;
  const text = await res.text().catch(() => '');
  if (text) {
    try { data = JSON.parse(text); } catch (_) { data = { message: text }; }
  }
  if (!res.ok) {
    const message =
      (data && (data.error || data.message)) ||
      ('Request failed (' + res.status + ')');
    throw new ApiError(message, res.status);
  }
  return data || {};
}

/* Central error surface: 402 = out of credits, 401 = needs login. */
function handleApiError(err, fallbackMessage) {
  if (err && err.status === 402) {
    toast('Credits khatam ho gaye hain. Plan upgrade karo ya credits refill ka wait karo.', 'error');
    if (els.plansGrid) {
      els.plansGrid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    loadMe().catch(() => {});
    return;
  }
  if (err && err.status === 401) {
    toast('Pehle login karo, phir ye kaam hoga.', 'error');
    openAuthModal('login');
    return;
  }
  toast((err && err.message) || fallbackMessage || 'Kuch gadbad ho gayi.', 'error');
}

/* ---------- Normalisers (tolerate string/object shapes) ---------- */

function filePathOf(file) {
  if (!file) return '';
  if (typeof file === 'string') return file;
  return file.path || file.name || file.file || '';
}

function projectFiles(project) {
  if (!project || !Array.isArray(project.files)) return [];
  return project.files.map(filePathOf).filter(Boolean).sort();
}

function projectCheckpoints(project) {
  if (!project || !Array.isArray(project.checkpoints)) return [];
  return project.checkpoints;
}

function checkpointIdOf(cp) {
  return cp && (cp.id || cp._id || cp.checkpointId);
}

function checkpointLabelOf(cp) {
  if (!cp) return 'Checkpoint';
  if (typeof cp === 'string') return cp;
  return cp.label || cp.name || 'Checkpoint';
}

function checkpointTimeOf(cp) {
  if (!cp || typeof cp === 'string') return '';
  const raw = cp.createdAt || cp.created_at || cp.time || cp.date;
  if (!raw) return '';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? String(raw) : d.toLocaleString();
}

function logTextOf(entry) {
  if (entry === null || entry === undefined) return '';
  if (typeof entry === 'string') return entry;
  return entry.message || entry.text || entry.line || JSON.stringify(entry);
}

function logKindOf(entry, text) {
  const level = entry && typeof entry === 'object' ? String(entry.level || entry.type || '') : '';
  const hay = (level + ' ' + text).toLowerCase();
  if (/error|fail|exception/.test(hay)) return 'log-error';
  if (/warn/.test(hay)) return 'log-warn';
  if (/done|success|complete|ready|✓|✔/.test(hay)) return 'log-success';
  return '';
}

function statusOf(projectOrStatus) {
  const raw = typeof projectOrStatus === 'string'
    ? projectOrStatus
    : (projectOrStatus && projectOrStatus.status);
  return String(raw || '').toLowerCase();
}

function isDone(status) { return DONE_STATUSES.includes(statusOf(status)); }
function isError(status) { return ERROR_STATUSES.includes(statusOf(status)); }
function isRunning(status) { return RUNNING_STATUSES.includes(statusOf(status)); }

/* ---------- Header: mode / credits / user ---------- */

function renderMode() {
  if (!els.modeBadge) return;
  const mode = String(state.mode || '').toLowerCase();
  if (!mode) {
    els.modeBadge.textContent = 'Checking mode…';
  } else if (mode === 'ai' || mode.includes('provider')) {
    els.modeBadge.textContent = 'AI mode';
  } else if (mode.includes('local') || mode.includes('template')) {
    els.modeBadge.textContent = 'Local template mode';
  } else {
    els.modeBadge.textContent = state.mode + ' mode';
  }
  els.modeBadge.dataset.mode = mode;
}

function renderUser() {
  const user = state.user;
  const loggedIn = Boolean(user && !user.guest);

  if (els.creditsBadge) {
    if (user && user.credits !== undefined && user.credits !== null) {
      els.creditsBadge.textContent = user.credits + ' credits';
      show(els.creditsBadge);
    } else {
      hide(els.creditsBadge);
    }
  }

  if (els.userBadge) {
    if (user) {
      const name = user.guest ? 'Guest' : (user.username || 'User');
      els.userBadge.textContent = user.plan ? name + ' · ' + user.plan : name;
      show(els.userBadge);
    } else {
      hide(els.userBadge);
    }
  }

  if (loggedIn) {
    hide(els.loginBtn);
    hide(els.registerBtn);
    show(els.logoutBtn);
  } else {
    show(els.loginBtn);
    show(els.registerBtn);
    hide(els.logoutBtn);
  }
}

/* ---------- Plans ---------- */

function planPriceText(plan) {
  const price = plan.price;
  if (price === undefined || price === null || price === '' || Number(price) === 0) {
    return 'Free';
  }
  if (typeof price === 'string' && /[₹$€£]/.test(price)) return price;
  const currency = plan.currency || '₹';
  const period = plan.period || plan.billing || '';
  return currency + price + (period ? '/' + period : '');
}

function renderPlans() {
  if (!els.plansGrid) return;
  els.plansGrid.innerHTML = '';

  if (!state.plans.length) {
    els.plansGrid.appendChild(el('p', 'empty-state', 'Plans abhi load nahi hue.'));
    return;
  }

  const currentPlanId = state.user && state.user.plan
    ? String(state.user.plan).toLowerCase()
    : '';

  state.plans.forEach((plan) => {
    const card = el('article', 'plan-card');
    const planId = String(plan.id || plan.name || '').toLowerCase();
    const isCurrent = currentPlanId && planId === currentPlanId;
    if (isCurrent) card.classList.add('plan-current', 'active');

    card.appendChild(el('h3', 'plan-name', plan.name || plan.id || 'Plan'));
    card.appendChild(el('p', 'plan-price', planPriceText(plan)));

    if (plan.credits !== undefined && plan.credits !== null) {
      card.appendChild(el('p', 'plan-credits', plan.credits + ' credits'));
    }
    if (plan.description) {
      card.appendChild(el('p', 'plan-desc', plan.description));
    }

    const features = Array.isArray(plan.features) ? plan.features : [];
    if (features.length) {
      const list = el('ul', 'plan-features');
      features.forEach((feature) => list.appendChild(el('li', '', feature)));
      card.appendChild(list);
    }

    const btn = el('button', 'btn ' + (isCurrent ? 'btn-ghost' : 'btn-primary') + ' btn-block',
      isCurrent ? 'Current plan' : 'Choose ' + (plan.name || 'plan'));
    btn.type = 'button';
    btn.disabled = Boolean(isCurrent);
    btn.addEventListener('click', () => {
      if (!state.user || state.user.guest) {
        openAuthModal('register');
        toast('Pehle account banao, phir plan choose karo.');
      } else {
        /* No fake checkout: payments are not wired up yet. */
        toast('Online payment abhi live nahi hai — plan upgrade ke liye Its2Pawan se contact karo.');
      }
    });
    card.appendChild(btn);
    els.plansGrid.appendChild(card);
  });
}

/* ---------- Project list ---------- */

function renderProjectList() {
  if (!els.projectList) return;
  els.projectList.innerHTML = '';

  if (!state.projects.length) {
    const empty = el('li', 'empty-state');
    empty.innerHTML = 'No projects yet.<br>Describe one and hit Generate.';
    els.projectList.appendChild(empty);
    return;
  }

  state.projects.forEach((project) => {
    const item = el('li', 'project-item');
    if (state.currentProject && String(state.currentProject.id) === String(project.id)) {
      item.classList.add('active', 'selected');
    }
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.title = project.name || 'Untitled project';

    item.appendChild(el('span', 'project-name', project.name || 'Untitled project'));
    const meta = [project.type, project.status].filter(Boolean).join(' · ');
    if (meta) item.appendChild(el('span', 'project-meta', meta));

    const open = () => openProject(project.id).catch((err) => handleApiError(err));
    item.addEventListener('click', open);
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    els.projectList.appendChild(item);
  });
}

/* ---------- Build status + log terminal ---------- */

function setBuildStatus(status, label) {
  if (!els.buildStatus) return;
  const key = statusOf(status) || 'idle';
  els.buildStatus.textContent = label || (key.charAt(0).toUpperCase() + key.slice(1));
  els.buildStatus.dataset.status = key;
  els.buildStatus.className = 'build-status status-' + key;
}

function renderLogs(logs) {
  if (!els.buildLog) return;
  els.buildLog.innerHTML = '';

  const entries = Array.isArray(logs) ? logs : [];
  if (!entries.length) {
    const line = el('div', 'log-line log-muted');
    line.appendChild(el('span', 'log-prefix', '$'));
    line.appendChild(document.createTextNode(' ready — waiting for your first build…'));
    els.buildLog.appendChild(line);
    return;
  }

  entries.forEach((entry) => {
    const text = logTextOf(entry);
    const line = el('div', 'log-line ' + logKindOf(entry, text));
    line.appendChild(el('span', 'log-prefix', '$'));
    line.appendChild(document.createTextNode(' ' + text));
    els.buildLog.appendChild(line);
  });

  /* Terminal auto-scroll: always stick to the newest line. */
  els.buildLog.scrollTop = els.buildLog.scrollHeight;
}

function appendLog(text, kind) {
  if (!els.buildLog) return;
  const line = el('div', 'log-line ' + (kind || ''));
  line.appendChild(el('span', 'log-prefix', '$'));
  line.appendChild(document.createTextNode(' ' + text));
  els.buildLog.appendChild(line);
  els.buildLog.scrollTop = els.buildLog.scrollHeight;
}

/* ---------- File tree ---------- */

function renderFileTree() {
  if (!els.fileTree) return;
  els.fileTree.innerHTML = '';

  const files = projectFiles(state.currentProject);
  if (!files.length) {
    els.fileTree.appendChild(el('li', 'empty-state', 'Generated files will appear here.'));
    return;
  }

  const seenDirs = new Set();
  files.forEach((path) => {
    const parts = path.split('/');
    /* Folder rows (nested-ish): one row per new directory level. */
    for (let depth = 0; depth < parts.length - 1; depth += 1) {
      const dir = parts.slice(0, depth + 1).join('/');
      if (seenDirs.has(dir)) continue;
      seenDirs.add(dir);
      const dirItem = el('li', 'file-item file-dir', '▸ ' + parts[depth] + '/');
      dirItem.style.paddingLeft = (8 + depth * 14) + 'px';
      dirItem.title = dir;
      els.fileTree.appendChild(dirItem);
    }

    const depth = parts.length - 1;
    const item = el('li', 'file-item', parts[parts.length - 1]);
    item.style.paddingLeft = (8 + depth * 14) + 'px';
    item.title = path;
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.dataset.path = path;
    if (path === state.activeFile) item.classList.add('active', 'selected');

    const open = () => openFile(path).catch((err) => handleApiError(err));
    item.addEventListener('click', open);
    item.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    els.fileTree.appendChild(item);
  });
}

/* ---------- Editor: tabs, line numbers, save ---------- */

function renderTabs() {
  if (!els.editorTabs) return;
  els.editorTabs.innerHTML = '';

  state.openTabs.forEach((tab) => {
    const tabEl = el('div', 'editor-tab' + (tab.path === state.activeFile ? ' active selected' : ''));
    tabEl.setAttribute('role', 'tab');
    tabEl.title = tab.path;

    const label = el('span', 'tab-label',
      tab.path.split('/').pop() + (tab.dirty ? ' ●' : ''));
    label.addEventListener('click', () => activateTab(tab.path));
    tabEl.appendChild(label);

    const close = el('button', 'tab-close', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close ' + tab.path);
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      closeTab(tab.path);
    });
    tabEl.appendChild(close);
    els.editorTabs.appendChild(tabEl);
  });

  if (els.currentFileLabel) {
    els.currentFileLabel.textContent = state.activeFile || 'No file open';
  }
}

function updateLineNumbers() {
  if (!els.lineNumbers || !els.codeEditor) return;
  const count = els.codeEditor.value.split('\n').length;
  let text = '';
  for (let i = 1; i <= count; i += 1) text += i + '\n';
  els.lineNumbers.textContent = text;
  els.lineNumbers.scrollTop = els.codeEditor.scrollTop;
}

function activateTab(path) {
  const tab = state.openTabs.get(path);
  if (!tab) return;
  state.activeFile = path;
  if (els.codeEditor) {
    els.codeEditor.value = tab.content;
    els.codeEditor.scrollTop = 0;
    els.codeEditor.scrollLeft = 0;
  }
  updateLineNumbers();
  renderTabs();
  renderFileTree();
}

function closeTab(path) {
  const tab = state.openTabs.get(path);
  if (tab && tab.dirty && !window.confirm(path + ' me unsaved changes hain. Phir bhi band karun?')) {
    return;
  }
  state.openTabs.delete(path);
  if (state.activeFile === path) {
    const remaining = Array.from(state.openTabs.keys());
    if (remaining.length) {
      activateTab(remaining[remaining.length - 1]);
    } else {
      state.activeFile = null;
      if (els.codeEditor) els.codeEditor.value = '';
      updateLineNumbers();
      renderTabs();
      renderFileTree();
    }
  } else {
    renderTabs();
  }
}

async function openFile(path) {
  if (!state.currentProject) return;
  if (state.openTabs.has(path)) {
    activateTab(path);
    return;
  }

  let content = null;
  /* Prefer fresh content from the server; fall back to any inline
     content the project payload already carried. */
  try {
    const data = await api(
      '/api/projects/' + encodeURIComponent(state.currentProject.id) +
      '/file?path=' + encodeURIComponent(path)
    );
    content = data.content !== undefined ? data.content : '';
  } catch (err) {
    const inline = (state.currentProject.files || []).find(
      (f) => f && typeof f === 'object' && filePathOf(f) === path && typeof f.content === 'string'
    );
    if (!inline) throw err;
    content = inline.content;
  }

  state.openTabs.set(path, { path, content: String(content), dirty: false });
  activateTab(path);
}

async function saveActiveFile() {
  if (!state.currentProject || !state.activeFile) {
    toast('Pehle koi file kholo, phir save karo.');
    return;
  }
  const tab = state.openTabs.get(state.activeFile);
  if (!tab) return;
  const content = els.codeEditor ? els.codeEditor.value : tab.content;

  if (els.saveFileBtn) els.saveFileBtn.disabled = true;
  try {
    await api('/api/projects/' + encodeURIComponent(state.currentProject.id) + '/file', {
      method: 'PUT',
      body: { path: tab.path, content },
    });
    tab.content = content;
    tab.dirty = false;
    renderTabs();
    toast('Saved: ' + tab.path, 'success');
  } catch (err) {
    handleApiError(err, 'File save nahi hui.');
  } finally {
    if (els.saveFileBtn) els.saveFileBtn.disabled = false;
  }
}

/* Pick the most useful file to auto-open after a build. */
function preferredFile(files) {
  const priorities = [
    'src/index.js', 'index.html', 'src/main.js', 'main.py', 'bot.py',
    'manifest.json', 'package.json', 'README.md',
  ];
  for (const candidate of priorities) {
    if (files.includes(candidate)) return candidate;
  }
  const pluginMain = files.find((f) => /src\/main\/java\/.*\.java$/.test(f));
  return pluginMain || files[0] || null;
}

/* ---------- Checkpoints ---------- */

function renderCheckpoints() {
  if (!els.checkpointList) return;
  els.checkpointList.innerHTML = '';

  const checkpoints = projectCheckpoints(state.currentProject);
  if (!checkpoints.length) {
    els.checkpointList.appendChild(el('li', 'empty-state', 'No checkpoints yet.'));
    return;
  }

  checkpoints.forEach((cp) => {
    const item = el('li', 'checkpoint-item');
    const info = el('span', 'checkpoint-info');
    info.appendChild(el('span', 'checkpoint-label', checkpointLabelOf(cp)));
    const when = checkpointTimeOf(cp);
    if (when) info.appendChild(el('span', 'checkpoint-time', when));
    item.appendChild(info);

    const rollbackBtn = el('button', 'btn btn-ghost btn-small', 'Rollback');
    rollbackBtn.type = 'button';
    rollbackBtn.addEventListener('click', () => {
      rollbackToCheckpoint(checkpointIdOf(cp), checkpointLabelOf(cp))
        .catch((err) => handleApiError(err));
    });
    item.appendChild(rollbackBtn);
    els.checkpointList.appendChild(item);
  });
}

async function createCheckpoint() {
  if (!state.currentProject) {
    toast('Pehle koi project kholo ya generate karo.');
    return;
  }
  const fallback = 'Checkpoint ' + new Date().toLocaleString();
  const label = window.prompt('Checkpoint ka label:', fallback);
  if (label === null) return;

  try {
    await api('/api/projects/' + encodeURIComponent(state.currentProject.id) + '/checkpoint', {
      method: 'POST',
      body: { label: label.trim() || fallback },
    });
    await refreshCurrentProject();
    toast('Checkpoint ban gaya.', 'success');
  } catch (err) {
    handleApiError(err, 'Checkpoint nahi bana.');
  }
}

async function rollbackToCheckpoint(checkpointId, label) {
  if (!state.currentProject || !checkpointId) return;
  if (!window.confirm('"' + label + '" par rollback karun? Uske baad ke changes chale jayenge.')) {
    return;
  }
  await api('/api/projects/' + encodeURIComponent(state.currentProject.id) + '/rollback', {
    method: 'POST',
    body: { checkpointId },
  });
  /* Editor state is stale after a rollback — reset it. */
  state.openTabs.clear();
  state.activeFile = null;
  if (els.codeEditor) els.codeEditor.value = '';
  updateLineNumbers();
  await refreshCurrentProject();
  const first = preferredFile(projectFiles(state.currentProject));
  if (first) await openFile(first).catch(() => {});
  toast('Rollback ho gaya: ' + label, 'success');
}

/* ---------- Project open / refresh ---------- */

function applyProject(project) {
  state.currentProject = project || null;
  if (project) {
    if (els.projectName) els.projectName.value = project.name || '';
    if (project.type && PROJECT_TYPES.includes(project.type)) {
      selectType(project.type, { scroll: false });
    }
    if (els.promptInput && project.prompt) els.promptInput.value = project.prompt;
    setBuildStatus(project.status || 'idle');
  }
  renderProjectList();
  renderFileTree();
  renderCheckpoints();
  renderTabs();
}

async function refreshCurrentProject() {
  if (!state.currentProject) return null;
  const data = await api('/api/projects/' + encodeURIComponent(state.currentProject.id));
  applyProject(data.project || data);
  return state.currentProject;
}

async function openProject(id) {
  stopPolling();
  const data = await api('/api/projects/' + encodeURIComponent(id));
  const project = data.project || data;

  state.openTabs.clear();
  state.activeFile = null;
  if (els.codeEditor) els.codeEditor.value = '';
  updateLineNumbers();
  applyProject(project);

  if (els.workspace) els.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });

  /* Show existing logs; keep polling if a build is still running. */
  try {
    const logData = await api('/api/projects/' + encodeURIComponent(id) + '/logs');
    renderLogs(logData.logs);
    if (logData.status) setBuildStatus(logData.status);
    if (isRunning(logData.status) || isRunning(project.status)) {
      pollBuild(id);
    }
  } catch (_) {
    renderLogs([]);
  }

  const first = preferredFile(projectFiles(project));
  if (first && !isRunning(project.status)) {
    await openFile(first).catch(() => {});
  }
}

function clearWorkspace() {
  stopPolling();
  state.currentProject = null;
  state.openTabs.clear();
  state.activeFile = null;
  if (els.codeEditor) els.codeEditor.value = '';
  if (els.promptInput) els.promptInput.value = '';
  if (els.projectName) els.projectName.value = '';
  updateLineNumbers();
  setBuildStatus('idle', 'Idle');
  renderLogs([]);
  renderProjectList();
  renderFileTree();
  renderCheckpoints();
  renderTabs();
}

/* ---------- Generate flow ---------- */

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

/* Poll build logs every 800ms until the build is done or errors. */
function pollBuild(projectId) {
  stopPolling();
  let attempts = 0;
  const maxAttempts = 750; /* ~10 minutes at 800ms */

  const tick = async () => {
    attempts += 1;
    let data;
    try {
      data = await api('/api/projects/' + encodeURIComponent(projectId) + '/logs');
    } catch (err) {
      if (attempts >= maxAttempts) {
        stopPolling();
        state.generating = false;
        if (els.generateBtn) els.generateBtn.disabled = false;
        handleApiError(err, 'Build logs nahi mil rahe.');
      }
      return;
    }

    renderLogs(data.logs);
    const status = statusOf(data.status);
    if (status) setBuildStatus(status);

    if (isDone(status) || isError(status)) {
      stopPolling();
      state.generating = false;
      if (els.generateBtn) els.generateBtn.disabled = false;

      await Promise.allSettled([refreshCurrentProject(), loadProjects(), loadMe()]);

      if (isDone(status)) {
        toast('Project ready hai — files load ho gayi.', 'success');
        const first = preferredFile(projectFiles(state.currentProject));
        if (first && !state.openTabs.has(first)) {
          await openFile(first).catch(() => {});
        }
      } else {
        toast('Build fail ho gaya. Log me error dekho.', 'error');
      }
      return;
    }

    if (attempts >= maxAttempts) {
      stopPolling();
      state.generating = false;
      if (els.generateBtn) els.generateBtn.disabled = false;
      toast('Build abhi bhi chal raha hai — thodi der baad project dobara kholo.');
    }
  };

  tick();
  state.pollTimer = setInterval(tick, 800);
}

function slugifyName(text, fallback) {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

async function generateProject() {
  if (state.generating) return;

  const prompt = els.promptInput ? els.promptInput.value.trim() : '';
  if (!prompt) {
    toast('Pehle prompt likho — kya banana hai?');
    if (els.promptInput) els.promptInput.focus();
    return;
  }

  const type = (els.typeSelect && els.typeSelect.value) || state.selectedType;
  const provider = els.providerSelect ? els.providerSelect.value : 'auto';
  const name = (els.projectName && els.projectName.value.trim()) ||
    slugifyName(prompt.split(/\s+/).slice(0, 5).join(' '), type + '-project');
  if (els.projectName) els.projectName.value = name;

  state.generating = true;
  if (els.generateBtn) els.generateBtn.disabled = true;
  setBuildStatus('running', 'Generating…');
  renderLogs([]);
  appendLog('Creating project "' + name + '" (' + type + ')…');

  try {
    const data = await api('/api/projects', {
      method: 'POST',
      body: { name, type, prompt, provider },
    });
    const project = data.project || data;
    if (!project || !project.id) {
      throw new ApiError('Server ne project id nahi diya.', 500);
    }

    state.openTabs.clear();
    state.activeFile = null;
    if (els.codeEditor) els.codeEditor.value = '';
    updateLineNumbers();
    applyProject(project);
    if (els.workspace) els.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });

    /* If creation alone did not start generation, start it now. */
    if (NOT_STARTED_STATUSES.includes(statusOf(project.status))) {
      appendLog('Starting generation…');
      await api('/api/projects/' + encodeURIComponent(project.id) + '/generate', {
        method: 'POST',
        body: { prompt, type, provider },
      });
      setBuildStatus('running', 'Generating…');
    }

    await loadProjects().catch(() => {});
    pollBuild(project.id);
  } catch (err) {
    state.generating = false;
    if (els.generateBtn) els.generateBtn.disabled = false;
    setBuildStatus('error', 'Error');
    appendLog('Error: ' + (err.message || 'generation start nahi hua'), 'log-error');
    handleApiError(err, 'Project generate nahi hua.');
  }
}

/* ---------- Project actions ---------- */

function requireProject() {
  if (state.currentProject) return true;
  toast('Pehle koi project kholo ya generate karo.');
  return false;
}

async function renameProject() {
  if (!requireProject()) return;
  const name = window.prompt('Project ka naya naam:', state.currentProject.name || '');
  if (name === null || !name.trim()) return;
  try {
    const data = await api(
      '/api/projects/' + encodeURIComponent(state.currentProject.id) + '/rename',
      { method: 'POST', body: { name: name.trim() } }
    );
    if (data.project) applyProject(data.project);
    else await refreshCurrentProject();
    await loadProjects().catch(() => {});
    toast('Project rename ho gaya.', 'success');
  } catch (err) {
    handleApiError(err, 'Rename nahi hua.');
  }
}

async function duplicateProject() {
  if (!requireProject()) return;
  try {
    const data = await api(
      '/api/projects/' + encodeURIComponent(state.currentProject.id) + '/duplicate',
      { method: 'POST', body: {} }
    );
    await loadProjects().catch(() => {});
    const copy = data.project || data;
    toast('Project duplicate ho gaya.', 'success');
    if (copy && copy.id) await openProject(copy.id).catch(() => {});
  } catch (err) {
    handleApiError(err, 'Duplicate nahi hua.');
  }
}

async function deleteProject() {
  if (!requireProject()) return;
  const name = state.currentProject.name || 'ye project';
  if (!window.confirm('"' + name + '" delete karun? Ye wapas nahi aayega.')) return;
  try {
    await api('/api/projects/' + encodeURIComponent(state.currentProject.id), {
      method: 'DELETE',
    });
    clearWorkspace();
    await loadProjects().catch(() => {});
    toast('Project delete ho gaya.', 'success');
  } catch (err) {
    handleApiError(err, 'Delete nahi hua.');
  }
}

function downloadProject() {
  if (!requireProject()) return;
  window.location.href =
    '/api/projects/' + encodeURIComponent(state.currentProject.id) + '/download';
}

/* ---------- Type selection ---------- */

function selectType(type, options) {
  if (!PROJECT_TYPES.includes(type)) return;
  state.selectedType = type;
  if (els.typeSelect) els.typeSelect.value = type;
  els.typeCards.forEach((card) => {
    const selected = card.dataset.type === type;
    card.classList.toggle('selected', selected);
    card.classList.toggle('active', selected);
    card.classList.toggle('is-selected', selected);
    card.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
  if (options && options.scroll && els.workspace) {
    els.workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (els.promptInput) els.promptInput.focus({ preventScroll: true });
  }
}

/* ---------- Auth modal ---------- */

function openAuthModal(mode) {
  state.authMode = mode === 'register' ? 'register' : 'login';
  if (els.authTitle) {
    els.authTitle.textContent = state.authMode === 'register' ? 'Create account' : 'Log in';
  }
  if (els.authSubmit) {
    els.authSubmit.textContent = state.authMode === 'register' ? 'Register' : 'Log in';
  }
  if (els.authPassword) {
    els.authPassword.autocomplete =
      state.authMode === 'register' ? 'new-password' : 'current-password';
  }
  if (els.authError) {
    els.authError.textContent = '';
    hide(els.authError);
  }
  show(els.authModal);
  if (els.authUsername) els.authUsername.focus();
}

function closeAuthModal() {
  hide(els.authModal);
  if (els.authPassword) els.authPassword.value = '';
}

function showAuthError(message) {
  if (!els.authError) {
    toast(message, 'error');
    return;
  }
  els.authError.textContent = message;
  show(els.authError);
}

async function submitAuth() {
  const username = els.authUsername ? els.authUsername.value.trim() : '';
  const password = els.authPassword ? els.authPassword.value : '';
  if (!username || !password) {
    showAuthError('Username aur password dono bharo.');
    return;
  }

  if (els.authSubmit) els.authSubmit.disabled = true;
  try {
    const data = await api('/api/auth/' + state.authMode, {
      method: 'POST',
      body: { username, password },
    });
    if (data.user) {
      state.user = data.user;
      renderUser();
      renderPlans();
    } else {
      await loadMe();
    }
    closeAuthModal();
    await loadProjects().catch(() => {});
    toast(
      state.authMode === 'register'
        ? 'Account ban gaya. Welcome, ' + username + '!'
        : 'Welcome back, ' + username + '!',
      'success'
    );
  } catch (err) {
    showAuthError(err.message || 'Auth fail ho gaya. Dobara try karo.');
  } finally {
    if (els.authSubmit) els.authSubmit.disabled = false;
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch (err) {
    handleApiError(err, 'Logout nahi hua.');
    return;
  }
  clearWorkspace();
  await Promise.allSettled([loadMe(), loadProjects()]);
  toast('Logout ho gaya. Phir milte hain!', 'success');
}

/* ---------- Loaders ---------- */

async function loadHealth() {
  const data = await api('/api/health');
  state.mode = data.mode || (data.ok ? 'local' : null);
  renderMode();
  return data;
}

async function loadMe() {
  const data = await api('/api/me');
  state.user = data.user || data || null;
  renderUser();
  renderPlans();
  return state.user;
}

async function loadProjects() {
  const data = await api('/api/projects');
  state.projects = Array.isArray(data.projects) ? data.projects : [];
  renderProjectList();
  return state.projects;
}

async function loadPlans() {
  const data = await api('/api/plans');
  state.plans = Array.isArray(data.plans) ? data.plans : [];
  renderPlans();
  return state.plans;
}

/* ---------- Event wiring ---------- */

function bindEvents() {
  els.typeCards.forEach((card) => {
    card.addEventListener('click', () => selectType(card.dataset.type, { scroll: true }));
  });

  if (els.typeSelect) {
    els.typeSelect.addEventListener('change', () => selectType(els.typeSelect.value));
  }

  if (els.promptForm) {
    els.promptForm.addEventListener('submit', (event) => {
      event.preventDefault();
      generateProject();
    });
  } else if (els.generateBtn) {
    els.generateBtn.addEventListener('click', generateProject);
  }

  if (els.newProjectBtn) {
    els.newProjectBtn.addEventListener('click', () => {
      clearWorkspace();
      if (els.promptInput) els.promptInput.focus();
      toast('Naya project — prompt likho aur Generate dabao.');
    });
  }

  if (els.loginBtn) els.loginBtn.addEventListener('click', () => openAuthModal('login'));
  if (els.registerBtn) els.registerBtn.addEventListener('click', () => openAuthModal('register'));
  if (els.logoutBtn) els.logoutBtn.addEventListener('click', logout);
  if (els.authClose) els.authClose.addEventListener('click', closeAuthModal);
  if (els.authModal) {
    els.authModal.addEventListener('click', (event) => {
      if (event.target === els.authModal) closeAuthModal();
    });
  }
  if (els.authForm) {
    els.authForm.addEventListener('submit', (event) => {
      event.preventDefault();
      submitAuth();
    });
  } else if (els.authSubmit) {
    els.authSubmit.addEventListener('click', submitAuth);
  }

  if (els.saveFileBtn) els.saveFileBtn.addEventListener('click', saveActiveFile);
  if (els.checkpointBtn) {
    els.checkpointBtn.addEventListener('click', () => {
      createCheckpoint().catch((err) => handleApiError(err));
    });
  }
  if (els.downloadBtn) els.downloadBtn.addEventListener('click', downloadProject);
  if (els.renameBtn) els.renameBtn.addEventListener('click', renameProject);
  if (els.duplicateBtn) els.duplicateBtn.addEventListener('click', duplicateProject);
  if (els.deleteBtn) els.deleteBtn.addEventListener('click', deleteProject);

  if (els.codeEditor) {
    els.codeEditor.addEventListener('input', () => {
      const tab = state.activeFile ? state.openTabs.get(state.activeFile) : null;
      if (tab) {
        tab.content = els.codeEditor.value;
        tab.dirty = true;
        renderTabs();
      }
      updateLineNumbers();
    });
    els.codeEditor.addEventListener('scroll', () => {
      if (els.lineNumbers) {
        els.lineNumbers.scrollTop = els.codeEditor.scrollTop;
      }
    });
    els.codeEditor.addEventListener('keydown', (event) => {
      if (event.key === 'Tab') {
        event.preventDefault();
        const start = els.codeEditor.selectionStart;
        const end = els.codeEditor.selectionEnd;
        els.codeEditor.setRangeText('  ', start, end, 'end');
        els.codeEditor.dispatchEvent(new Event('input'));
      }
    });
  }

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveActiveFile();
    }
    if (event.key === 'Escape' && els.authModal && !els.authModal.classList.contains('hidden')) {
      closeAuthModal();
    }
  });
}

/* ---------- Init ---------- */

async function init() {
  cacheElements();
  bindEvents();
  selectType((els.typeSelect && els.typeSelect.value) || state.selectedType);
  setBuildStatus('idle', 'Idle');
  updateLineNumbers();
  renderUser();
  renderMode();

  const results = await Promise.allSettled([
    loadHealth(),
    loadMe(),
    loadProjects(),
    loadPlans(),
  ]);

  const healthResult = results[0];
  if (healthResult.status === 'rejected') {
    if (els.modeBadge) els.modeBadge.textContent = 'Server offline';
    toast('Server se connect nahi ho pa raha. Page refresh karke dekho.', 'error');
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
