const { app, BrowserWindow, ipcMain, screen, clipboard, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// On/off toggle: starting Dash while it already runs turns it off. So the one "Dash" shortcut
// (Start menu, Ctrl+Alt+D) switches it on and off, and autostart never opens a second island.
if (!app.requestSingleInstanceLock()) process.exit(0);
app.on('second-instance', () => app.quit());

// Off means off: kill every helper process tree (the venv python starts a second python under it).
let quitting = false;
const children = [];
app.on('will-quit', () => {
  quitting = true;
  for (const c of children) {
    if (c.exitCode !== null) continue;
    try { require('child_process').execFileSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
  }
});

const PORT = 47800;
// Your own settings, kept out of git. See config.example.js.
const CONFIG_FILE = path.join(__dirname, 'private', 'config.js');
const CONFIG = fs.existsSync(CONFIG_FILE) ? require(CONFIG_FILE) : {};
const MY_EMAIL = (CONFIG.email || '').toLowerCase(); // your work account: Chrome profile for Asana, git author fallback
const W = 540, H = 520; // room for the expanded island; everything outside the pill is click-through
// Folders scanned (two levels deep) to map a PR's repo name to a local clone.
const REPO_ROOTS = CONFIG.repoRoots?.length ? CONFIG.repoRoots : [path.join(os.homedir(), 'Desktop')];
const chats = require('./chats');
const PR_RE = /https:\/\/(bitbucket\.org|github\.com)\/([\w.-]+)\/([\w.-]+)\/(?:pull-requests|pull)\/(\d+)/g;
// "Create PR" links that git push prints for a new branch (Bitbucket and GitHub).
const CREATE_RE = /https:\/\/(bitbucket\.org|github\.com)\/([\w.-]+)\/([\w.-]+)\/(?:pull-requests\/new\?source=|pull\/new\/)([\w.\/%-]+)/g;
// Same repo name can live on both hosts (the website does), so repos are keyed by host/owner/repo.
const REMOTE_RE = /(bitbucket\.org|github\.com)[:/]([^/]+)\/([^/]+?)(?:\.git)?$/;
const STALE_MS = 3 * 3600e3;

let win;
// session_id -> { id, folder, title, topic, state, updated, progress: { step, total, text }, transcript,
//                model, effort, context (tokens the last turn sent) }
const sessions = new Map();
let prompts = { day: new Date().toDateString(), n: 0 }; // prompts sent today, counted from hooks since Dash started
let prs = [];               // persisted to userData/prs.json
let prFile;

// ---- Where the island sits: dragged anywhere; dropped near a screen edge it docks there ----
// dock.x/y is the pill's anchor on screen (top-center of the pill when free). The window is placed
// so the pill touches the docked edge and grows into the screen; the island hides half of itself there when idle.
const SNAP_PX = 80;
let dock = { edge: 'top', x: null, y: null };
const dockFile = () => path.join(app.getPath('userData'), 'dock.json');

function placeWindow() {
  const anchor = dock.x == null ? null : { x: dock.x, y: dock.y };
  const b = (anchor ? screen.getDisplayNearestPoint(anchor) : screen.getPrimaryDisplay()).bounds;
  const ax = anchor ? anchor.x : b.x + b.width / 2, ay = anchor ? anchor.y : b.y;
  const at = {
    top:    [ax - W / 2, b.y],
    bottom: [ax - W / 2, b.y + b.height - H],
    left:   [b.x, ay - 54], // room above the pill, so the panel opens beside it and grows down
    right:  [b.x + b.width - W, ay - 54],
    free:   [ax - W / 2, ay - 20], // pill sits 20px below the window top and grows downward
  }[dock.edge];
  const x = Math.min(Math.max(at[0], b.x), b.x + b.width - W);
  const y = Math.min(Math.max(at[1], b.y), b.y + b.height - H);
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
  // Near a screen side the window stops at the edge; the pill still sits at its own spot inside it.
  const px = Math.round(ax - x), py = Math.round(ay + 16 - y);
  if (px !== dock.ax || py !== dock.ay) { dock.ax = px; dock.ay = py; win.webContents.send('anchor', px, py); }
}

let dragTimer = null;
ipcMain.on('drag-start', () => {
  const start = screen.getCursorScreenPoint();
  // While dragging, the island is a 32px circle centred under the cursor (anchor = its top-centre).
  const grab = { dx: 0, dy: 16 };
  dock = { edge: 'free', x: start.x, y: start.y - grab.dy };
  push();
  clearInterval(dragTimer);
  dragTimer = setInterval(() => {
    const c = screen.getCursorScreenPoint();
    dock.x = c.x - grab.dx;
    dock.y = c.y - grab.dy;
    placeWindow();
  }, 16);
  setTimeout(() => endDrag(), 60000); // never stay stuck in drag mode
});
ipcMain.on('drag-end', () => endDrag());

function endDrag() {
  if (!dragTimer) return;
  clearInterval(dragTimer);
  dragTimer = null;
  const b = screen.getDisplayNearestPoint({ x: dock.x, y: dock.y }).bounds;
  const cy = dock.y + 16; // circle center
  const gaps = { top: cy - b.y, bottom: b.y + b.height - cy, left: dock.x - b.x, right: b.x + b.width - dock.x };
  const [edge, gap] = Object.entries(gaps).sort((a, b2) => a[1] - b2[1])[0];
  if (gap < SNAP_PX) dock.edge = edge;
  placeWindow();
  fs.writeFileSync(dockFile(), JSON.stringify(dock));
  push();
}

function createWindow() {
  try { dock = JSON.parse(fs.readFileSync(dockFile(), 'utf8')); } catch {}
  win = new BrowserWindow({
    width: W, height: H,
    frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: true, // focusable so the task box can take typing; it only focuses on click
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }, // no dictionaries loaded
  });
  placeWindow();
  // Page errors go to userData/dash.log, since the island has no visible console.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 3) fs.appendFileSync(path.join(app.getPath('userData'), 'dash.log'), `${new Date().toISOString()} ${e.message} (${e.sourceId || ''}:${e.lineNumber || ''})\n`);
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // Hidden from screen share, recording and screenshots (still visible to you). On unless turned off in Tools.
  win.setContentProtection(storeRead('settings')?.hideShare !== false);
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile('island/index.html');
}

const oneLine = (s, n) => (s || '').replace(/<\/?[\w-]+[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const name = s => s.title || s.topic || s.folder;
const alert = ev => win.webContents.send('event', ev);

// Images (album art, app icons) are tens of KB; they travel only when they change ("assets"),
// so the frequent state pushes stay small.
let assetsVersion = 0;
const assetsChanged = () => { assetsVersion++; };
ipcMain.handle('assets', () => ({ art: media?.art || null, appIcons }));

function state() {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.state !== 'working' && now - s.updated > STALE_MS) sessions.delete(id);
  return {
    sessions: [...sessions.values()].map(({ transcript, readSize, since, ...s }) => s), // file bookkeeping stays in main
    prs: prs.filter(p => !p.hidden), usage, wispr, privacy, stack,
    media: media && { ...media, art: undefined, hasArt: !!media.art },
    meetings: meetings.filter(m => (m.end || m.start) > Date.now()), dock, prsCheckedAt, prsBusy, prsBlocked, hourly, assetsVersion,
    stackMap: STACK_MAP, layers: CONFIG.layers, calendar: calState, starting: [...starting], vpn, github,
    promptsToday: prompts.day === new Date().toDateString() ? prompts.n : 0,
  };
}
const push = () => win && win.webContents.send('state', state());
const savePrs = () => fs.writeFileSync(prFile, JSON.stringify(prs, null, 2));

// ---- Claude Code hooks ----

function onHook(h) {
  const id = h.session_id;
  if (!id) return;
  if (h.hook_event_name === 'SessionEnd') {
    sessions.delete(id);
    return push();
  }
  let s = sessions.get(id);
  // Opening or resuming a chat is not activity; a chat shows up once it gets a prompt.
  if (!s && h.hook_event_name !== 'UserPromptSubmit') return;
  // since: links are only picked up from transcript lines written after Dash first saw this chat
  if (!s) sessions.set(id, s = { id, folder: path.basename(h.cwd || '') || 'Claude', state: 'idle', since: new Date().toISOString() });
  s.updated = Date.now();
  if (h.transcript_path) s.transcript = h.transcript_path;
  readTranscript(s);

  switch (h.hook_event_name) {
    case 'UserPromptSubmit':
      s.state = 'working';
      if (!s.topic) s.topic = oneLine(h.prompt, 50);
      if (prompts.day !== new Date().toDateString()) prompts = { day: new Date().toDateString(), n: 0 };
      prompts.n++;
      capturePrs(h.prompt, s);
      break;
    case 'Notification':
      s.state = 'waiting';
      alert({ title: name(s), body: h.message || 'Needs your input', kind: 'waiting', ms: 8000 });
      break;
    case 'Stop':
      if (h.stop_hook_active) break;
      s.state = 'done';
      alert({ title: name(s), body: oneLine(h.last_assistant_message, 120), kind: 'done' });
      capturePrs(h.last_assistant_message, s);
      break;
    case 'StopFailure': // turn ended on an API error
      s.state = 'failed';
      alert({ title: name(s), body: oneLine(h.error || h.message || 'Turn failed', 120), kind: 'failed', ms: 8000 });
      break;
  }
  push();
}

// ---- Transcript tail: chat title and plan progress ("step 3 of 5") ----
// The desktop app writes "custom-title" entries; progress comes from the app's update_plan tool or the CLI's TodoWrite.

const TAIL_BYTES = 512 * 1024;
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text || '').join(' ') : '';

function readTranscript(s) {
  if (!s.transcript) return;
  let lines;
  try {
    // Unchanged file since the last read: nothing new to parse (the 3 s poll is mostly this case).
    const size = fs.statSync(s.transcript).size;
    if (size === s.readSize) return;
    s.readSize = size;
    const fd = fs.openSync(s.transcript, 'r');
    const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    fs.closeSync(fd);
    lines = buf.toString('utf8').split('\n');
    if (size > TAIL_BYTES) lines.shift(); // first line is cut
  } catch { return; }

  let items = null, step = null, todos = null;
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.customTitle) s.title = e.customTitle;
    // Model, effort and context in use come from the latest assistant turn. Context in use is the
    // whole prompt that turn sent: fresh input plus cache reads plus cache writes.
    if (e.type === 'assistant' && e.message?.usage) {
      const u = e.message.usage;
      s.model = e.message.model || s.model;
      s.effort = e.effort || s.effort;
      s.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
    const fresh = !s.peek && e.timestamp && e.timestamp >= s.since; // peek: standup only reads titles
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c.type === 'tool_use' && /update_plan$/.test(c.name) && c.input?.items) { items = c.input.items; step = null; todos = null; }
      if (c.type === 'tool_use' && c.name === 'TodoWrite' && c.input?.todos) { todos = c.input.todos; items = null; }
      if (fresh && c.type === 'text' && e.type === 'assistant') capturePrs(c.text, s);
      if (c.type === 'tool_result') {
        const text = textOf(c.content);
        const m = /step (\d+) of (\d+)/.exec(text);
        if (m) step = +m[1];
        if (fresh) captureCreates(text, s); // git push output
      }
    }
  }

  // PRs are grouped by chat name, so a renamed chat renames its PRs.
  if (s.id && s.title && prs.some(p => p.session === s.id && p.title !== s.title)) {
    for (const p of prs) if (p.session === s.id) p.title = s.title;
    savePrs();
  }

  if (items) {
    const i = step ? step - 1 : items.findIndex(x => x.status === 'in_progress');
    s.progress = { step: i + 1, total: items.length, text: items[i]?.content || '' };
  } else if (todos) {
    const cur = todos.find(t => t.status === 'in_progress');
    s.progress = { step: todos.filter(t => t.status === 'completed').length + (cur ? 1 : 0), total: todos.length, text: cur?.activeForm || cur?.content || '' };
  }
}

// Progress changes mid-turn with no hook, so re-read live sessions every few seconds.
setInterval(() => {
  let changed = false;
  for (const s of sessions.values()) {
    if (s.state !== 'working' && s.state !== 'waiting') continue;
    const before = JSON.stringify([s.title, s.progress, s.context, s.model]);
    readTranscript(s);
    changed ||= before !== JSON.stringify([s.title, s.progress, s.context, s.model]);
  }
  if (changed) push();
}, 3000);

// ---- PR tracking (links come from Claude's messages, status from local git) ----

// Dismissed PRs stay in the file as hidden, so a transcript re-read never brings them back.
function capturePrs(text, s) {
  let added = false;
  for (const m of (text || '').matchAll(PR_RE)) {
    const url = m[0];
    if (prs.some(p => p.url === url)) continue;
    const key = `${m[1]}/${m[2]}/${m[3]}`.toLowerCase();
    // The real PR replaces this chat's "create PR" row for the same repo.
    for (const p of prs) if (p.status === 'create' && p.key === key && p.session === s.id) p.hidden = true;
    prs.unshift({ url, key, repo: m[3], number: +m[4], title: name(s), session: s.id, added: Date.now(), status: 'open' });
    added = true;
  }
  if (added) { savePrs(); refreshAll(); } // refreshAll runs one at a time, so two PRs in one repo never fetch together
}

function captureCreates(text, s) {
  let added = false;
  for (const m of (text || '').matchAll(CREATE_RE)) {
    const key = `${m[1]}/${m[2]}/${m[3]}`.toLowerCase();
    const branch = decodeURIComponent(m[4]);
    if (prs.some(p => p.key === key && (p.branch === branch || (p.session === s.id && p.status !== 'create')))) continue;
    prs.unshift({ url: m[0], key, repo: m[3], branch, title: name(s), session: s.id, added: Date.now(), status: 'create' });
    added = true;
  }
  if (added) { savePrs(); push(); }
}

// Never prompt for credentials from the background; a fetch that needs login just fails quietly.
// Bitbucket moved git over SSH to ssh.bitbucket.org; clones made before that still name the old host.
const BITBUCKET_MOVED = ['-c', 'url.git@ssh.bitbucket.org:.insteadOf=git@bitbucket.org:'];
// Two GitHub accounts live on this laptop, and git cannot ask which one from the background. The account
// name (no secret) comes from github.json: {"user": "..."}. Without it GitHub repos are skipped, and the PR tab says so.
const GITHUB_AS = () => { const u = storeRead('github')?.user; return /^[\w-]+$/.test(u || '') ? ['-c', `credential.https://github.com.username=${u}`] : []; };
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
const git = (cwd, args) => new Promise(res =>
  execFile('git', ['-C', cwd, ...BITBUCKET_MOVED, ...GITHUB_AS(), ...args], { timeout: 60000, windowsHide: true, env: GIT_ENV }, (err, out) => res(err ? null : out.trim())));

function subdirs(root, depth) {
  let out = [];
  try {
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name === 'node_modules' || d.name.startsWith('.')) continue;
      const p = path.join(root, d.name);
      out.push(p);
      if (depth > 1) out = out.concat(subdirs(p, depth - 1));
    }
  } catch {}
  return out;
}

// ponytail: index built once per run; a repo cloned after Dash starts needs a Dash restart to be found.
let repoIndex = null; // a promise, so PRs captured together share one scan
// Gives { dir, remote }: a clone can have more than one remote (a fork as origin and the company repo beside it).
async function findRepo(key) {
  repoIndex ||= (async () => {
    const index = {};
    for (const root of REPO_ROOTS) for (const dir of subdirs(root, 2)) {
      if (!fs.existsSync(path.join(dir, '.git'))) continue;
      for (const line of (await git(dir, ['remote', '-v']) || '').split('\n')) {
        const [remote, url] = line.split(/\s+/), m = REMOTE_RE.exec(url || '');
        const k = m && `${m[1]}/${m[2]}/${m[3]}`.toLowerCase();
        if (k && !index[k]) index[k] = { dir, remote };
      }
    }
    return index;
  })();
  const index = await repoIndex;
  if (index[key]) return index[key];
  // Renamed org or workspace (acme vs acme-inc): match host + repo name if only one clone fits.
  const [host, , repo] = key.split('/');
  const same = Object.keys(index).filter(k => k.startsWith(host + '/') && k.endsWith('/' + repo));
  return same.length === 1 ? index[same[0]] : undefined;
}

// open: no merge commit yet. merged: on a remote branch but not main. deployed: in origin/main (or master).
// Bitbucket merge and squash commits say "(pull request #N)", GitHub says "Merge pull request #N" or "(#N)".
async function refreshPr(pr) {
  const { dir, remote } = await findRepo(pr.key) || {};
  if (!dir) return (pr.status = 'unknown');
  await git(dir, ['fetch', '--quiet', remote]);
  const sha = await mergeCommit(dir, remote, pr.number);
  if (!sha) return (pr.status = 'open');
  pr.status = await inMain(dir, remote, sha) ? 'deployed' : 'merged';
}
const mergeCommit = (dir, remote, n) => git(dir, ['log', `--remotes=${remote}`, '-1', '--format=%H', '-E', `--grep=pull request #${n}([^0-9]|$)|\\(#${n}\\)`]);
const inMain = async (dir, remote, sha) => await git(dir, ['merge-base', '--is-ancestor', sha, `${remote}/main`]) !== null
  || await git(dir, ['merge-base', '--is-ancestor', sha, `${remote}/master`]) !== null;

// Calls queue behind each other, so the timer and a new PR never fetch the same repo at once.
let refreshing = Promise.resolve();
// A PR moving forward (Open to Merged, Merged to Deployed) gets a popup; first checks of new PRs stay quiet.
const PR_STEP = { open: 1, merged: 2, deployed: 3 };
let prsCheckedAt = 0;
const refreshAll = () => (refreshing = refreshing.then(async () => {
  for (const pr of prs.filter(p => !p.hidden && !['deployed', 'create'].includes(p.status))) {
    const before = pr.status, seenBefore = pr.checked;
    await refreshPr(pr);
    pr.checked = Date.now();
    if (seenBefore && PR_STEP[pr.status] > (PR_STEP[before] || 0)) {
      alert({ kind: 'done', title: `PR ${pr.status === 'deployed' ? 'deployed' : 'merged'}: ${pr.repo} #${pr.number}`, body: pr.title, sub: pr.status === 'deployed' ? 'Now in main' : 'In development, not in main yet', ms: 8000 });
    }
  }
  prsCheckedAt = Date.now();
  savePrs();
  push();
}).catch(() => {}));

// The Refresh button also looks for PRs Dash never saw: branches your Claude chats pushed in the last 14 days.
// Only yours are added. A PR you merely read or reviewed is left out, and so is anything already in main.
let prsBusy = false, prsBlocked = []; // blocked: repos git could not reach
async function findMine() {
  const byRepo = new Map(), since = Date.now() - 14 * 864e5;
  prsBlocked = [];
  for (const f of await chats.findPrs(14, PR_RE, CREATE_RE)) if (f.at >= since) byRepo.set(f.key, [...(byRepo.get(f.key) || []), f]);
  const queue = [...byRepo], found = [];
  await Promise.all(Array.from({ length: 6 }, async () => { // six repos at a time
    for (let job; (job = queue.shift());) try { found.push(...await mineInRepo(...job)); } catch (e) { logLine(`PR search ${job[0]}: ${e.message}`); }
  }));
  for (const f of found) {
    // A branch that now has a number replaces its "To create" row, and what you removed stays removed.
    if (f.number) for (const p of prs) if (p.status === 'create' && p.key === f.key && p.branch === f.branch) p.hidden = true;
    if (!prs.some(p => p.url === f.url || (p.key === f.key && (f.number ? p.number === f.number : p.branch === f.branch)))) prs.push({ ...f, added: f.at, status: f.merged ? 'merged' : f.number ? 'open' : 'create' });
  }
  prs.sort((a, b) => b.added - a.added);
}

async function mineInRepo(key, list) {
  const { dir, remote } = await findRepo(key) || {};
  if (!dir) return [];
  await git(dir, ['fetch', '--quiet', remote]);
  const refs = await git(dir, ['ls-remote', remote, 'refs/heads/*', 'refs/pull/*/head']);
  if (refs === null) { prsBlocked.push(key.split('/').slice(1).join('/')); return []; } // no access: say so rather than guess
  const heads = new Map(), pulls = new Map(); // branch: commit, commit: PR number (GitHub only)
  for (const line of refs.split('\n')) {
    const [sha, ref] = line.split('\t'), n = /^refs\/pull\/(\d+)\//.exec(ref || '');
    if (n) pulls.set(sha, +n[1]); else heads.set((ref || '').slice(11), sha);
  }
  // "Merged in <branch> (pull request #N)" on Bitbucket, "Merge pull request #N from <org>/<branch>" on GitHub.
  const merged = new Map(), numbers = new Map();
  for (const s of (await git(dir, ['log', `--remotes=${remote}`, '--since=90.days', '--format=%s']) || '').split('\n')) {
    const b = /^Merged in (\S+) \(pull request #(\d+)\)/.exec(s), g = /^Merge pull request #(\d+) from [^/]+\/(\S+)/.exec(s);
    if (b || g) { const [branch, n] = b ? [b[1], +b[2]] : [g[2], +g[1]]; merged.set(n, branch); numbers.set(branch, n); }
  }
  const github = key.startsWith('github.com'), pushed = new Map(list.filter(f => f.branch).map(f => [f.branch, f])), out = new Map();
  for (const [branch, f] of pushed) {
    const n = numbers.get(branch) || pulls.get(heads.get(branch));
    if (n) out.set(n, { ...f, number: n, url: f.url.replace(/\/pull(-requests)?\/new.*/, `/pull$1/${n}`) });
  }
  // Bitbucket does not tell git about open PRs, so an unmerged number counts when the chat that names it pushed to this repo.
  const open = new Set();
  if (!github) for (const f of list) if (f.number && !out.has(f.number) && !merged.has(f.number)) { out.set(f.number, f); open.add(f.session); }
  for (const [branch, f] of pushed) {
    if (numbers.has(branch) || pulls.has(heads.get(branch)) || !heads.has(branch) || open.has(f.session)) continue;
    if (await inMain(dir, remote, heads.get(branch))) continue;
    out.set(branch, f);
  }
  const keep = [];
  for (const f of out.values()) {
    if (f.number && merged.has(f.number)) {
      const sha = await mergeCommit(dir, remote, f.number);
      if (sha && await inMain(dir, remote, sha)) continue; // already deployed: nothing left to follow
      f.merged = true;
    }
    keep.push(f);
  }
  return keep;
}

ipcMain.on('prs:refresh', async () => {
  if (prsBusy) return;
  prsBusy = true;
  push();
  try { await findMine(); await refreshAll(); } catch (e) { logLine(`PR search: ${e.message}`); }
  prsBusy = false;
  push();
});

// ---- Claude tab: what Claude wrote per hour, and earlier chats ----

let hourly = null;
const readHourly = async () => { try { hourly = await chats.hourly(12); push(); } catch (e) { logLine(`hourly: ${e.message}`); } };
ipcMain.handle('chats:earlier', () => chats.earlier(14, 30, new Set(sessions.keys())));

// ---- IPC from the island ----

ipcMain.on('interactive', (_e, on) => win.setIgnoreMouseEvents(!on, { forward: true }));
// A text box was clicked. Windows can put Dash in front while the page inside it still gets no keys, so ask for both.
ipcMain.on('take-keys', () => {
  const front = win.isFocused(), page = win.webContents.isFocused();
  if (front && page) return;
  logLine(`text box clicked: window ${front ? 'has' : 'had no'} focus, page ${page ? 'has' : 'had no'} focus`);
  win.setIgnoreMouseEvents(false);
  win.focus();
  win.webContents.focus();
});
ipcMain.handle('state', () => state());
ipcMain.on('copy', (_e, text) => clipboard.writeText(String(text)));
ipcMain.on('open', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
ipcMain.on('quit', () => app.quit()); // power button: everything stops, helpers included (will-quit)
ipcMain.on('dismiss-session', (_e, id) => { sessions.delete(id); push(); }); // comes back on its next prompt
ipcMain.on('dismiss-pr', (_e, url) => { for (const p of prs) if (p.url === url) p.hidden = true; savePrs(); push(); });

ipcMain.on('restore-pr', (_e, url) => { for (const p of prs) if (p.url === url) p.hidden = false; savePrs(); push(); }); // Undo

// Local task board: the island owns the list, main only persists it.
const tasksFile = () => path.join(app.getPath('userData'), 'tasks.json');
ipcMain.handle('tasks:get', () => { try { return JSON.parse(fs.readFileSync(tasksFile(), 'utf8')); } catch { return []; } });
ipcMain.on('tasks:save', (_e, list) => { if (Array.isArray(list)) fs.writeFileSync(tasksFile(), JSON.stringify(list, null, 2)); });

// ---- Claude usage limits (sent by hooks/statusline.js; only terminal sessions run a status line) ----

let usage = null;
function onUsage(d) {
  if (!d.rate_limits) return;
  usage = { ...usage, ...d.rate_limits, at: Date.now() };
  push();
}

// The same numbers Claude Code's /usage shows, read with the CLI's own login (claude auth login).
// The token never leaves this machine except to api.anthropic.com. Expired token: keep the last numbers.
async function pollClaudeUsage() {
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', '.credentials.json'), 'utf8')).claudeAiOauth;
    if (!creds?.accessToken || creds.expiresAt < Date.now()) return;
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: `Bearer ${creds.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return;
    const u = await r.json();
    const windowOf = w => w && { used_percentage: w.utilization, resets_at: Date.parse(w.resets_at) / 1000 };
    const x = u.extra_usage;
    usage = {
      five_hour: windowOf(u.five_hour), seven_day: windowOf(u.seven_day),
      extra: x?.is_enabled ? { used: x.used_credits / 10 ** (x.decimal_places ?? 2), limit: x.monthly_limit / 10 ** (x.decimal_places ?? 2), currency: x.currency } : null,
      at: Date.now(),
    };
    push();
  } catch {}
}

// Wispr Flow keeps its weekly word count in its own config; the desktop hard limit is in its feature flags.
let wispr = null;
function readWispr() {
  try {
    const dir = path.join(process.env.APPDATA, 'Wispr Flow');
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    const flags = JSON.parse(fs.readFileSync(path.join(dir, 'feature-flags-cache.json'), 'utf8'));
    const limits = JSON.stringify(flags).match(/"desktop":\{"soft":(\d+),"hard":(\d+)\}/);
    const sub = cfg.prefs?.user?.subscription;
    const next = {
      words: cfg.prefs?.cache?.statistics?.wordsThisWeek ?? 0,
      limit: sub?.isSubscribed ? null : (limits ? +limits[2] : 2000), // paid plans are unlimited
      plan: sub?.plan,
    };
    if (JSON.stringify(next) !== JSON.stringify(wispr)) { wispr = next; push(); }
  } catch {}
}

// ---- Calendar: today and tomorrow through Claude's Google Calendar connector ----
// The company account has secret iCal links turned off. Reminder popups that Google Calendar shows
// through Chrome (title, then a range like "5pm to 5:15pm") still count, as a second source.

const calendar = require('./calendar');
let meetings = []; // { title, start, end, link } from both sources
let fetched = [], toasts = [];
// ---- GitHub contribution graph (contributions.js), read once an hour; the last good one is kept on disk ----

const ghFile = () => path.join(app.getPath('userData'), 'contributions.json');
let github = null; // { at, user, days, busy, error }: a failed check keeps the last good days
async function pollContributions() {
  if (github?.busy) return;
  const user = storeRead('github')?.user;
  if (!/^[\w-]+$/.test(user || '')) github = { error: 'No GitHub account set' };
  else {
    github = { ...github, busy: true };
    push();
    try {
      github = { at: Date.now(), user, days: await require('./contributions').fetchDays(user) };
      fs.writeFileSync(ghFile(), JSON.stringify(github));
    } catch (e) { github = { ...github, busy: false, error: `Could not check: ${e.message}` }; }
  }
  push();
}
ipcMain.on('contributions:refresh', () => pollContributions());
function startContributions() {
  try { const g = JSON.parse(fs.readFileSync(ghFile(), 'utf8')); if (g.user === storeRead('github')?.user) github = g; } catch {}
  pollContributions();
  setInterval(pollContributions, 36e5);
}

let calState = { at: 0, busy: false, error: null }; // at = last good answer
let calTried = 0;
const calFile = () => path.join(app.getPath('userData'), 'calendar.json');

function mergeMeetings() {
  toasts = toasts.filter(m => m.end > Date.now());
  meetings = calendar.merge(fetched, toasts);
}

function fetchCalendar() {
  return new Promise(resolve => {
    const child = require('child_process').spawn(claudeExe(), calendar.ARGS, {
      windowsHide: true, cwd: os.tmpdir(),
      env: { ...process.env, MCP_CONNECTION_NONBLOCKING: 'false' }, // wait for the connector before the first turn
    });
    children.push(child);
    const done = r => { clearTimeout(timer); const i = children.indexOf(child); if (i >= 0) children.splice(i, 1); resolve(r); };
    const timer = setTimeout(() => child.kill(), 90e3);
    let out = '';
    child.stdout.setEncoding('utf8').on('data', c => (out += c));
    child.stderr.resume();
    child.on('error', () => done({ ok: false, error: 'Claude is not installed' }));
    child.stdin.on('error', () => {});
    child.on('close', () => done(calendar.parse(out)));
    child.stdin.end(calendar.question());
  });
}

async function pollCalendar() {
  if (calState.busy) return;
  calTried = Date.now();
  calState = { ...calState, busy: true };
  push();
  const r = await fetchCalendar();
  if (r.ok) {
    fetched = r.meetings;
    calState = { at: Date.now(), busy: false, error: null };
    fs.writeFileSync(calFile(), JSON.stringify({ at: calState.at, meetings: fetched }));
  } else calState = { ...calState, busy: false, error: r.error }; // the last good list stays
  mergeMeetings();
  push();
  checkMeetings();
}

// Hourly from 8:00 to 22:00, sooner after a failure. Checked often, so waking from sleep catches up by itself.
function calendarTick() {
  const h = new Date().getHours(), wait = calState.error ? 15 * 60e3 : 36e5;
  if (h >= 8 && h < 22 && Date.now() - Math.max(calState.at, calTried) >= wait) pollCalendar();
}
function startCalendar() {
  try { const c = JSON.parse(fs.readFileSync(calFile(), 'utf8')); fetched = calendar.merge(c.meetings); calState.at = +c.at || 0; mergeMeetings(); } catch {}
  if (Date.now() - calState.at >= 36e5) pollCalendar();
  setInterval(calendarTick, 5 * 60e3);
}
ipcMain.on('calendar:refresh', () => pollCalendar());

// "5pm", "5:15pm", "10:30 am" -> today's time in ms. The end inherits am/pm from the start ("5 – 5:15pm").
function clockToday(text, fallbackPeriod) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m) return null;
  let h = +m[1] % 12;
  if ((m[3] || fallbackPeriod || '').toLowerCase() === 'pm') h += 12;
  const d = new Date();
  d.setHours(h, +(m[2] || 0), 0, 0);
  return d.getTime();
}

function parseRange(body) {
  const m = /(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*[–-]\s*(\d{1,2}(?::\d{2})?\s*(am|pm)?)/i.exec(body || '');
  if (!m) return null;
  const end = clockToday(m[2]);
  let start = clockToday(m[1], /am|pm/i.test(m[1]) ? null : m[3]);
  if (start == null || end == null) return null;
  if (start > end) start -= 12 * 36e5; // "11 – 12:30pm" means 11am
  return { start, end };
}

// Called for each Chrome/Edge notification; returns true when it was a calendar reminder.
function onCalendarToast(ev) {
  const range = parseRange(ev.body);
  if (!range) return false;
  const m = { title: ev.title, ...range, link: null };
  toasts.push(m);
  mergeMeetings();
  push();
  checkMeetings();
  // A reminder for a meeting already running (or with no usable time) still gets a card now.
  if (m.start <= Date.now()) alert({ kind: 'meeting', title: m.title, body: ev.body, sub: 'Calendar', ms: 20000 });
  return true;
}

// A card at 10 and again at 5 minutes before each meeting, with Join and Record (Grain).
const HEADS_UP_MIN = [10, 5];
const announced = new Set();
function checkMeetings() {
  for (const m of meetings) {
    const until = m.start - Date.now();
    // the tightest threshold already reached, so a meeting first seen at 7 min gets the 10-min card once, then the 5-min one
    const mark = HEADS_UP_MIN.filter(t => until > 0 && until <= t * 60e3).pop();
    const key = `${m.title}|${m.start}|${mark}`;
    if (mark && !announced.has(key)) {
      announced.add(key);
      const mins = Math.max(1, Math.round(until / 60e3));
      alert({ kind: 'meeting', title: m.title, body: `Starts in ${mins} min`, sub: 'Calendar', link: m.link, ms: 20000 });
    }
  }
}

// ---- App shortcuts and real app icons ----
// Icons are read from the installed apps themselves, so Slack and WhatsApp popups show the genuine logos.
const LOCAL = process.env.LOCALAPPDATA || '';
const GRAIN_EXE = path.join(LOCAL, 'Programs', '@sproutelectron-build', 'Grain.exe');
// Store app: its folder changes with each version and WindowsApps cannot be listed, so ask Windows once.
let whatsappExe = null;
const findWhatsApp = () => new Promise(res => execFile('powershell.exe',
  ['-NoProfile', '-Command', '(Get-AppxPackage 5319275A.WhatsAppDesktop).InstallLocation'], { windowsHide: true },
  (err, out) => { const dir = (out || '').trim(); whatsappExe = dir ? path.join(dir, 'WhatsApp.Root.exe') : null; res(); }));
const WHATSAPP_EXE = () => whatsappExe;
const APPS = {
  grain:    { exe: () => GRAIN_EXE },
  slack:    { exe: () => path.join(LOCAL, 'slack', 'slack.exe') },
  // Asana opens as a tab in the Chrome profile signed in as your work account (exe kept only for its icon).
  asana:    { exe: () => path.join(LOCAL, 'Asana', 'Asana.exe'), chrome: { email: MY_EMAIL, url: 'https://app.asana.com' } },
  postman:  { exe: () => path.join(LOCAL, 'Postman', 'Postman.exe'), web: 'https://web.postman.co' },
  // The exe only has a generic icon; the Store package keeps the real logo as an image.
  whatsapp: { exe: WHATSAPP_EXE, uri: 'whatsapp:', logo: () => whatsappExe && path.join(path.dirname(whatsappExe), 'Assets', 'AppList.targetsize-256.png') },
};
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
// The profile folder ("Profile 1") for an account, read from Chrome's own Local State each time.
function chromeProfileFor(email) {
  if (!email) return null;
  try {
    const ls = JSON.parse(fs.readFileSync(path.join(LOCAL, 'Google', 'Chrome', 'User Data', 'Local State'), 'utf8'));
    return Object.entries(ls.profile.info_cache).find(([, p]) => (p.user_name || '').toLowerCase() === email)?.[0] || null;
  } catch { return null; }
}

function launch(name) {
  const a = APPS[name];
  if (!a) return;
  if (a.chrome && fs.existsSync(CHROME_EXE)) {
    const profile = chromeProfileFor(a.chrome.email);
    return execFile(CHROME_EXE, [...(profile ? [`--profile-directory=${profile}`] : []), a.chrome.url], { windowsHide: true }, () => {});
  }
  const exe = a.exe();
  if (a.uri) return shell.openExternal(a.uri);
  if (exe && fs.existsSync(exe)) return shell.openPath(exe);
  if (a.web) shell.openExternal(a.web); // app not installed: its web version
}

// ---- "open <anything>": every app in the Start menu, plus a few websites ----
// Only names found in these lists can be opened, whoever asks (voice, typing or Claude).
const SITES = {
  gmail: 'https://mail.google.com', youtube: 'https://www.youtube.com', google: 'https://www.google.com',
  'google calendar': 'https://calendar.google.com', 'google drive': 'https://drive.google.com', 'google meet': 'https://meet.google.com',
  'google docs': 'https://docs.google.com', 'google sheets': 'https://sheets.google.com', github: 'https://github.com',
  bitbucket: 'https://bitbucket.org', linkedin: 'https://www.linkedin.com', 'chat gpt': 'https://chatgpt.com',
  ...CONFIG.sites,
};
const ALIASES = { // what you say: the Start menu name
  chrome: 'google chrome', teams: 'microsoft teams', 'v s code': 'visual studio code', 'vs code': 'visual studio code',
  zoom: 'zoom workplace', mongo: 'mongodb compass', explorer: 'file explorer', files: 'file explorer', edge: 'microsoft edge',
  'my sequel workbench': 'mysql workbench', vlc: 'vlc media player', store: 'microsoft store', 'to do': 'microsoft to do', wispr: 'wispr flow',
};
const JUNK_APP = /^uninstall|^install|read ?me|documentation|manual|release notes|license|help$|website|web site|wiki|howto|faq|user guide|what is new|^dash$/i;
const plain = s => s.replace(/\(.*?\)/g, ' ').replace(/['’]/g, '').replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
let startApps = []; // [{ name, say, id }]
const loadStartApps = () => new Promise(res => execFile('powershell.exe',
  ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'],
  { windowsHide: true, maxBuffer: 4e6 }, (_err, out) => {
    try { startApps = JSON.parse(out).filter(a => !JUNK_APP.test(a.Name)).map(a => ({ name: a.Name, say: plain(a.Name), id: a.AppID })).filter(a => a.say); } catch {}
    res();
  }));

function findApp(spoken) {
  return matchApp(spoken) || matchApp(plain(spoken).replace(/ (app|application|website)$/, '')); // "slack app", but "whats app" first
}
function matchApp(spoken) {
  const squash = s => s.replace(/ /g, '');
  const said = plain(spoken).replace(/^(the|my) /, '');
  if (!said) return null;
  const want = ALIASES[said] || said;
  if (APPS[want]) return { name: want[0].toUpperCase() + want.slice(1), key: want };
  const site = Object.keys(SITES).find(k => squash(k) === squash(want));
  const a = startApps.find(x => squash(x.say) === squash(want));
  if (a) return a;
  if (site) return { name: site.replace(/\b\w/g, c => c.toUpperCase()), url: SITES[site] };
  if (want.length < 3) return null;
  // Partial names ("davinci"): shortest match wins, whole words only.
  const part = startApps.filter(x => ` ${x.say} `.includes(` ${want} `))
    .sort((x, y) => y.say.startsWith(want) - x.say.startsWith(want) || x.say.length - y.say.length)[0];
  if (part || want.length < 4) return part || null;
  // Heard slightly wrong ("what's app", "post man", "slag"): the closest name, if it is really close.
  const names = [...Object.keys(APPS), ...Object.keys(ALIASES), ...Object.keys(SITES), ...startApps.map(x => x.say)];
  const best = names.map(n => [distance(squash(n), squash(want)) / Math.max(squash(n).length, squash(want).length), n]).sort((x, y) => x[0] - y[0])[0];
  return best[0] <= .25 ? matchApp(best[1]) : null;
}
// Edits needed to turn one word into the other.
function distance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
function openApp(spoken) {
  const a = findApp(String(spoken));
  if (!a) return null;
  if (a.key) launch(a.key);
  else if (a.url) shell.openExternal(a.url);
  else execFile('explorer.exe', ['shell:AppsFolder\\' + a.id], () => {}); // works for desktop and Store apps
  return a.name;
}
ipcMain.handle('open-app', (_e, spoken) => openApp(spoken));
// Names that contain what you typed; names that start with it come first, then short ones.
ipcMain.handle('find-apps', (_e, typed) => {
  const want = plain(String(typed));
  if (!want) return [];
  const rank = a => a.say.startsWith(want) ? 0 : ` ${a.say}`.includes(` ${want}`) ? 1 : a.say.includes(want) ? 2 : 9;
  return [...new Set(startApps.filter(a => rank(a) < 9).sort((a, b) => rank(a) - rank(b) || a.say.length - b.say.length).map(a => a.name))].slice(0, 5);
});

// ---- Voice: helper/voice.py, Whisper running on this laptop (offline, no tokens) ----
// Always running so Right Ctrl can start dictation; the speech model itself loads on first use
// and leaves memory after 10 unused minutes.
let voice = null, micBusy = false, handsFree = false;
const wakeOn = () => storeRead('settings')?.voiceWake === true;
const logLine = t => fs.appendFileSync(path.join(app.getPath('userData'), 'dash.log'), `${new Date().toISOString()} ${t}\n`);
const tellVoice = line => voice?.stdin.write(line + '\n');

// The Python helpers are optional: without helper/.venv, Dash runs with no music, voice or window control.
const PY = path.join(__dirname, 'helper', '.venv', 'Scripts', 'python.exe');
const hasPython = () => fs.existsSync(PY);

function startVoice() {
  if (!hasPython()) return logLine('no helper/.venv: music, voice and window control are off');
  const child = voice = require('child_process').spawn(PY, ['-u', path.join(__dirname, 'helper', 'voice.py')], { windowsHide: true });
  children.push(child);
  lines(child.stdout, ev => {
    // Dictated words are private: the log keeps only commands and the length of what was typed.
    if (ev.type === 'moved') { clipboard.writeText(ev.text); ev = { type: 'moved', text: '' }; }
    if (ev.type === 'session') handsFree = ev.text === 'on';
    // Hands-free hears everything said in the room: none of those words go to the log either.
    if (ev.type !== 'level') logLine(`voice: ${ev.type} ${handsFree && ev.type === 'heard' ? ev.text.length + ' characters' : ev.text}`.trim());
    win.webContents.send('voice', ev);
  });
  let err = '';
  child.stderr.on('data', c => { err = (err + c).slice(-600); });
  child.stdin.on('error', () => {});
  child.on('exit', code => {
    voice = null;
    if (quitting) return;
    handsFree = false;
    win.webContents.send('voice', { type: 'session', text: 'off' });
    logLine(`voice stopped (${code}) ${err.trim().split('\n').pop()}`);
    setTimeout(startVoice, 30000);
  });
  // Names help it hear "Slack" and not "slag"; the ones used most come first.
  const known = ['Slack', 'WhatsApp', 'Chrome', 'VS Code', 'Postman', 'Asana', 'Gmail', 'YouTube', 'GitHub', 'Bitbucket', 'LinkedIn', 'Grain', 'Claude', ...(CONFIG.names || [])];
  tellVoice('names ' + known.join(', '));
  tellVoice('wake ' + (wakeOn() ? 'on' : 'off'));
}

// "Hey Dash" lets go of the microphone while another app uses it, so meetings and Wispr Flow never trigger it.
function voiceMic(mic) {
  mic = mic.filter(n => n !== 'python.exe'); // Dash's own listener
  if (micBusy === mic.length > 0) return;
  micBusy = mic.length > 0;
  voice?.stdin.write((micBusy ? 'pause' : 'resume') + '\n');
}
ipcMain.on('voice-stop', () => voice?.stdin.write('stop\n'));
ipcMain.on('voice-wake', (_e, on) => {
  storeWrite('settings', { ...(storeRead('settings') || {}), voiceWake: !!on });
  tellVoice('wake ' + (on ? 'on' : 'off'));
});
ipcMain.on('voice-session', (_e, how) => { if (['on', 'off', 'toggle'].includes(how)) tellVoice('session ' + how); });
ipcMain.on('voice-do', (_e, step) => tellVoice('do ' + String(step).replace(/[\r\n]+/g, ' ')));
ipcMain.on('voice-pick', (_e, n) => { if (Number.isInteger(n)) tellVoice('pick ' + n); });
ipcMain.on('voice-retry', () => tellVoice('retry'));
ipcMain.on('voice-listen', () => tellVoice('listen'));
ipcMain.on('volume', (_e, how) => { if (['up', 'down', 'mute'].includes(how)) tellVoice('volume ' + how); });

ipcMain.on('grain', () => launch('grain'));
// VPN: hands your saved profile to OpenVPN GUI, which asks for the login itself. When it is already on,
// the click only shows OpenVPN's window, so one slip never cuts the connection.
const VPN_EXE = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'OpenVPN', 'bin', 'openvpn-gui.exe');
const vpnUp = () => Object.keys(require('os').networkInterfaces()).some(n => /^openvpn|^local area connection$/i.test(n)); // listed only while connected
ipcMain.handle('vpn', async () => { // null when it worked, else the reason
  if (!fs.existsSync(VPN_EXE)) return 'OpenVPN GUI is not installed';
  let files = [];
  try { files = fs.readdirSync(path.join(require('os').homedir(), 'OpenVPN', 'config')).filter(f => f.endsWith('.ovpn')); } catch {}
  if (!files.length) return 'No .ovpn profile in your OpenVPN\\config folder';
  const running = await new Promise(res => execFile('tasklist', ['/FI', 'IMAGENAME eq openvpn-gui.exe', '/NH'], { windowsHide: true }, (_e, out) => res(/openvpn-gui/i.test(out || ''))));
  const args = running ? ['--command', vpnUp() ? 'status' : 'connect', files[0]] : ['--connect', files[0]];
  return new Promise(res => {
    const child = require('child_process').spawn(VPN_EXE, args, { detached: true, stdio: 'ignore' });
    child.on('error', e => res(e.message)).on('spawn', () => { child.unref(); res(null); });
  });
});
ipcMain.on('launch', (_e, name) => launch(String(name)));

let appIcons = {};
async function loadAppIcons() {
  await findWhatsApp();
  for (const [name, a] of Object.entries(APPS)) {
    try {
      const logo = a.logo?.();
      if (logo && fs.existsSync(logo)) { appIcons[name] = 'data:image/png;base64,' + fs.readFileSync(logo).toString('base64'); continue; }
      const file = a.exe();
      if (file && fs.existsSync(file)) appIcons[name] = (await app.getFileIcon(file, { size: 'large' })).toDataURL();
    } catch {}
  }
  // Apps opened by name from the Apps tab: only their icon is needed here.
  for (const [name, file] of [['chrome', CHROME_EXE], ['code', path.join(LOCAL, 'Programs', 'Microsoft VS Code', 'Code.exe')]]) {
    try { if (fs.existsSync(file)) appIcons[name] = (await app.getFileIcon(file, { size: 'large' })).toDataURL(); } catch {}
  }
  assetsChanged();
  push();
}

// ---- Approve/Deny from the island (PermissionRequest hook) ----
// hooks/permission.js waits on this request. Your click answers it; after PERMISSION_WAIT_MS it gets
// an empty answer and Claude falls back to its own permission dialog.

const PERMISSION_WAIT_MS = 25000;
const pending = new Map(); // id -> { res, timer }

function summarize(tool, input = {}) {
  if (input.command) return input.command;
  if (input.file_path) return input.file_path;
  if (input.url) return input.url;
  return JSON.stringify(input);
}

// No hook fires when you answer inside Claude, but its chat file then gets the tool's result. Looks once a second, 10 minutes at most.
function whenAnswered(h, done) {
  const wanted = JSON.stringify(h.tool_input), since = new Date().toISOString(), end = Date.now() + 600e3;
  let size = 0;
  const timer = setInterval(() => {
    if (Date.now() > end || !h.transcript_path) return clearInterval(timer);
    try {
      const now = fs.statSync(h.transcript_path).size;
      if (now === size) return;
      size = now;
      if (resultFor(h.tool_name, wanted, tail(h.transcript_path, size), since)) { clearInterval(timer); done(); }
    } catch {}
  }, 1000);
}
function tail(file, size) {
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
  try { fs.readSync(fd, buf, 0, buf.length, size - buf.length); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}
// True when the latest call of this tool with this input has its result.
function resultFor(tool, wanted, text, since) {
  let id = null, got = false;
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c.type === 'tool_use' && c.name === tool && JSON.stringify(c.input) === wanted) { id = c.id; got = false; }
      if (c.type === 'tool_result' && c.tool_use_id === id && e.timestamp >= since) got = true; // not an older run of the same command
    }
  }
  return got;
}

function onPermission(h, res) {
  const id = String(Date.now() + Math.random());
  const s = sessions.get(h.session_id);
  whenAnswered(h, () => {
    if (pending.has(id)) answer(id, null); // answered in Claude: the card goes
    if (s?.state === 'waiting') { s.state = 'working'; push(); }
  });
  // A question or a plan has no Allow or Deny: say it once, you answer in Claude.
  if (h.tool_name === 'AskUserQuestion' || h.tool_name === 'ExitPlanMode') {
    res.writeHead(204).end();
    if (s) { s.state = 'waiting'; push(); }
    return alert({ kind: 'waiting', title: h.tool_name === 'ExitPlanMode' ? 'Claude has a plan for you' : 'Claude has a question', body: oneLine(h.tool_input?.questions?.[0]?.question, 160) || 'Open the chat to answer', sub: s ? name(s) : path.basename(h.cwd || ''), ms: 6000 });
  }
  const timer = setTimeout(() => answer(id, null), PERMISSION_WAIT_MS);
  pending.set(id, { res, timer });
  res.on('close', () => { if (pending.has(id)) answer(id, null); }); // hook gave up or Claude moved on
  if (s) { s.state = 'waiting'; push(); }
  win.webContents.send('event', {
    kind: 'prompt', prompt: id,
    title: `Allow ${h.tool_name || 'tool'}?`,
    body: oneLine(summarize(h.tool_name, h.tool_input), 160),
    sub: s ? name(s) : path.basename(h.cwd || ''),
  });
}

function answer(id, behavior) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  win.webContents.send('prompt-closed', id);
  if (p.res.writableEnded) return;
  if (!behavior) return p.res.writeHead(204).end();
  const decision = behavior === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'Denied from Dash' };
  p.res.writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
}
ipcMain.on('permission-answer', (_e, id, behavior) => answer(id, behavior === 'allow' ? 'allow' : 'deny'));

// ---- Windows helper (helper/helper.py): media, app notifications, mic/camera ----

let media = null, privacy = { mic: [], camera: [] }, helper = null;

function onHelper(ev) {
  if (ev.type === 'media') {
    const art = ev.title ? ev.art ?? media?.art : null; // art only arrives when the track changes
    if (art !== media?.art) assetsChanged();
    media = ev.title ? { ...ev, art, posAt: Date.now() } : null; // posAt: when position was read
    push();
  } else if (ev.type === 'privacy') {
    privacy = ev;
    voiceMic(ev.mic);
    push();
  } else if (ev.type === 'toast') {
    if (/Chrome|Edge/.test(ev.app) && onCalendarToast(ev)) return;
    if (ev.app === 'Claude') return onClaudeToast(ev);
    alert({ kind: 'toast', app: ev.app, logo: ev.logo, title: ev.title, body: ev.body, sub: ev.where || ev.app, ms: 6000 });
  }
}

// Claude desktop notifications: title is the chat name, body a one-line summary. Code sessions are
// already tracked through hooks, so a toast whose title matches one is a duplicate. The rest are
// Claude chats (no hooks exist for those), shown as sessions under "Claude chat".
function onClaudeToast(ev) {
  const t = (ev.title || '').trim();
  if (!t) return;
  for (const s of sessions.values()) if (s.kind !== 'chat' && name(s) === t) return;
  const id = 'chat:' + t;
  const waiting = /needs your (input|permission)|waiting for you/i.test(ev.body || '');
  let s = sessions.get(id);
  if (!s) sessions.set(id, s = { id, kind: 'chat', folder: 'Claude chat', title: t, since: new Date().toISOString() });
  s.state = waiting ? 'waiting' : 'done';
  s.updated = Date.now();
  push();
  alert({ kind: waiting ? 'waiting' : 'done', title: t, body: ev.body || 'Reply ready', sub: 'Claude chat', claude: true, ms: waiting ? 8000 : 6000 });
}

function startHelper() {
  if (!hasPython()) return;
  helper = require('child_process').spawn(PY, ['-u', path.join(__dirname, 'helper', 'helper.py')], { windowsHide: true });
  lines(helper.stdout, onHelper);
  helper.on('exit', () => { if (!quitting) setTimeout(startHelper, 30000); }); // restart if it ever dies
  children.push(helper);
}
ipcMain.on('media', (_e, cmd) => helper?.stdin.write(JSON.stringify({ cmd }) + '\n'));
ipcMain.on('media-seek', (_e, sec) => helper?.stdin.write(JSON.stringify({ seek: Number(sec) || 0 }) + '\n'));

// Calls fn with each parsed JSON line of a child process stream.
function lines(stream, fn) {
  let buf = '';
  stream.on('data', c => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      try { if (line) fn(JSON.parse(line)); } catch {}
    }
  });
}

// ---- Dev tab: local stack health ----

const STACK_MAP = { nodes: CONFIG.stack?.nodes || {}, edges: CONFIG.stack?.edges || [] };
const SERVICES = Object.entries(STACK_MAP.nodes).map(([port, [label]]) => [label, +port]);
let stack = [], vpn = false;

async function checkStack() {
  const next = await Promise.all(SERVICES.map(async ([label, port]) => ({ label, port, up: await services.isUp(port), canStop: services.canStop(port) })));
  const on = vpnUp();
  if (on !== vpn || JSON.stringify(next) !== JSON.stringify(stack)) { stack = next; vpn = on; push(); }
}

// The map opens a running screen in the browser, and starts or stops each service (services/index.js).
const SCREENS = new Set(Object.entries(STACK_MAP.nodes).filter(([, n]) => n[3]).map(([port]) => +port)); // the ones with a page to open
const services = require('./services')({ base: REPO_ROOTS[0], apps: CONFIG.stack?.services, pidFile: path.join(app.getPath('userData'), 'stack-pids.json') });
const starting = new Set();
ipcMain.on('stack:open', (_e, port) => { if (SCREENS.has(port)) shell.openExternal(`http://localhost:${port}`); });
const busy = (port, on) => { if (on) starting.add(port); else starting.delete(port); push(); };
for (const how of ['start', 'stop']) ipcMain.handle(`stack:${how}`, async (_e, port) => { // null when it worked, else the reason
  if (starting.has(port)) return null;
  busy(port, true);
  const problem = await services[how](port, busy).catch(e => e.message);
  await checkStack();
  busy(port, false);
  return problem;
});

// Every git checkout under the repo roots; the standup draft reads commits from these.
const gitDirs = () => [...new Set(REPO_ROOTS.flatMap(root => subdirs(root, 2)))]
  .filter(dir => fs.existsSync(path.join(dir, '.git')));

// ---- small JSON stores for the Tools tab (notes, reminders, shelf) ----

const storeFile = n => path.join(app.getPath('userData'), `${n}.json`);
const STORES = new Set(['notes', 'clips', 'reminders', 'shelf', 'settings']);
ipcMain.handle('clipboard:read', () => clipboard.readText()); // "save what I copied" in one click
// Notes can hold passwords and connection strings, so they are encrypted with Windows (DPAPI) as clips.bin.
const { safeStorage } = require('electron');
const ENCRYPTED = new Set(['clips']);
const secretFile = n => path.join(app.getPath('userData'), `${n}.bin`);
function storeRead(n) {
  if (ENCRYPTED.has(n)) {
    try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(secretFile(n)))); } catch {}
    // First run after the change: move the old plain-text file into the encrypted one.
    try {
      const plain = JSON.parse(fs.readFileSync(storeFile(n), 'utf8'));
      storeWrite(n, plain);
      fs.unlinkSync(storeFile(n));
      return plain;
    } catch { return null; }
  }
  try { return JSON.parse(fs.readFileSync(storeFile(n), 'utf8')); } catch { return null; }
}
function storeWrite(n, v) {
  if (ENCRYPTED.has(n)) return fs.writeFileSync(secretFile(n), safeStorage.encryptString(JSON.stringify(v)));
  fs.writeFileSync(storeFile(n), JSON.stringify(v, null, 2));
}
ipcMain.handle('store:get', (_e, n) => STORES.has(n) ? storeRead(n) : null);
function setShareHide(on) {
  win.setContentProtection(!!on);
  storeWrite('settings', { ...(storeRead('settings') || {}), hideShare: !!on });
  win.webContents.send('share-hide', !!on); // keeps the Tools button in step with the hotkey
}
ipcMain.on('share-hide', (_e, on) => setShareHide(on));
ipcMain.on('store:set', (_e, n, v) => { if (STORES.has(n)) storeWrite(n, v); });

// Drag a shelf file back out of the island into any app.
const DRAG_ICON = require('electron').nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 200), { width: 32, height: 32 });
ipcMain.on('drag-out', (e, file) => { if (fs.existsSync(file)) e.sender.startDrag({ file, icon: DRAG_ICON }); });
ipcMain.on('screenshot', () => shell.openExternal('ms-screenclip:')); // Windows' own snipping overlay

// ---- Standup brief: gather raw notes, then the claude CLI rewrites them with the standup prompt ----

const STANDUP_FILE = () => path.join(app.getPath('userData'), 'standup.json');

// Since the last standup, at most 3 days back; on Monday that still covers Friday.
function standupSince() {
  let last = 0;
  try { last = JSON.parse(fs.readFileSync(STANDUP_FILE(), 'utf8')).at || 0; } catch {}
  const floor = Date.now() - 3 * 864e5;
  const dayAgo = Date.now() - (new Date().getDay() === 1 ? 3 : 1) * 864e5;
  return Math.max(floor, Math.min(last || dayAgo, Date.now() - 12 * 36e5));
}

// Chat titles of Claude sessions written to since `since` (desktop app and CLI).
function chatTitles(since) {
  const root = path.join(os.homedir(), '.claude', 'projects');
  const titles = new Set();
  for (const dir of subdirs(root, 1)) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')); } catch {}
    for (const f of files) {
      const file = path.join(dir, f);
      try {
        if (fs.statSync(file).mtimeMs < since) continue;
        const s = { transcript: file, peek: true };
        readTranscript(s); // reuses the tail reader: gives title and plan progress
        if (s.title) titles.add(s.title);
      } catch {}
    }
  }
  return [...titles];
}

async function gatherStandup() {
  const since = standupSince();
  const iso = new Date(since).toISOString();
  const today = [], tomorrow = [], blockers = [];

  for (const dir of gitDirs()) {
    const email = (await git(dir, ['config', 'user.email'])) || MY_EMAIL;
    if (!email) continue; // an empty author would match everybody
    const log = await git(dir, ['log', '--all', '--no-merges', `--since=${iso}`, `--author=${email}`, '--format=%s']);
    const subjects = [...new Set((log || '').split('\n').filter(Boolean))];
    const line = subjects.slice(0, 5).join('; ');
    if (subjects.length && !today.some(t => t.endsWith(': ' + line))) today.push(`${path.basename(dir)}: ${line}`); // second clones repeat commits
  }
  for (const t of chatTitles(since)) today.push(`worked on ${t}`);
  for (const p of prs.filter(p => !p.hidden && p.added >= since)) {
    today.push(p.number ? `raised PR ${p.repo} #${p.number} (${p.title}), ${p.status}` : `pushed ${p.repo} ${p.branch} (${p.title}), PR not raised yet`);
  }
  for (const p of prs.filter(p => !p.hidden && p.status === 'merged')) tomorrow.push(`get ${p.repo} #${p.number} (${p.title}) deployed to prod`);

  let tasks = [];
  try { tasks = JSON.parse(fs.readFileSync(tasksFile(), 'utf8')); } catch {}
  for (const t of tasks) {
    if (t.stage === 'completed' && (t.moved || t.added) >= since) today.push(`${t.title} done`);
    if (['development', 'staging', 'pending', 'planning'].includes(t.stage)) tomorrow.push(`${t.title} (${t.stage})`);
    if (t.stage === 'blocked') blockers.push(t.title);
  }

  const list = a => a.length ? a.map(x => `- ${x}`).join('\n') : '- ';
  return `tday :\n${list(today)}\ntmrw :\n${list(tomorrow)}\ndependency :\n${list(blockers)}\nlearnings :\n- `;
}

function claudeExe() {
  const exe = path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  return fs.existsSync(exe) ? exe : 'claude';
}

// One claude CLI call with a prompt file as the whole system prompt.
// Lean: no tools, MCP servers, skills, plugins or hooks. Measured 2026-10-31: about 3k tokens and $0.03
// (API-equivalent) on Sonnet, versus 66k tokens and $0.40 with Claude Code's defaults.
function runClaude(promptFile, input, { model, effort } = {}) {
  const mine = path.join(__dirname, 'private', 'prompts', promptFile), own = fs.existsSync(mine) && mine;
  return new Promise(resolve => {
    const child = require('child_process').spawn(claudeExe(),
      ['-p', '--system-prompt-file', own || path.join(__dirname, 'prompts', promptFile), '--output-format', 'text',
        '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'local',
        ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])],
      { windowsHide: true, shell: claudeExe() === 'claude', cwd: os.tmpdir() });
    let out = '', err = '';
    child.stdout.on('data', c => (out += c));
    child.stderr.on('data', c => (err += c));
    const timer = setTimeout(() => child.kill(), ['high', 'xhigh', 'max'].includes(effort) ? 600000 : 180000);
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: e.message }); }); // claude is not installed
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      resolve(code === 0 && out.trim()
        ? { ok: true, text: out.trim() }
        : { ok: false, error: (err || out || `claude exited with ${code}`).trim().split('\n').pop() });
    });
    child.stdin.end(input);
  });
}

async function generateStandup(notes) {
  const r = await runClaude('standup.md', `Raw Input:\n${notes}`);
  if (r.ok) fs.writeFileSync(STANDUP_FILE(), JSON.stringify({ at: Date.now(), notes, output: r.text }, null, 2));
  return r;
}

// "Ask Dash": the command plus a snapshot of Dash's state go to Claude, which answers with
// {say, actions}; the island runs the actions (it owns tasks, reminders, focus and notes).
async function askDash(command, snapshot) {
  const r = await runClaude('dash.md', `Snapshot:\n${JSON.stringify(snapshot)}\n\nCommand: ${command}`);
  if (!r.ok) return { failed: true, say: r.error, actions: [] };
  try {
    const plan = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
    return { say: String(plan.say || ''), actions: Array.isArray(plan.actions) ? plan.actions : [] };
  } catch {
    return { say: r.text.slice(0, 140), actions: [] };
  }
}
// Mini Claude chat in Tools: the last turns go in as a transcript, plain text comes back.
const CHAT_MODELS = ['haiku', 'sonnet', 'opus', 'fable', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-4-5'], CHAT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
ipcMain.handle('chat', (_e, turns, pick = {}) => {
  const t = (Array.isArray(turns) ? turns : []).slice(-12)
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.text).slice(0, 8000)}`).join('\n\n');
  return runClaude('chat.md', t + '\n\nAssistant:', {
    model: CHAT_MODELS.includes(pick?.model) ? pick.model : 'sonnet',
    effort: CHAT_EFFORTS.includes(pick?.effort) ? pick.effort : 'medium',
  });
});
ipcMain.handle('ask', (_e, command, snapshot) => askDash(String(command), snapshot));

// Ctrl+Alt+A anywhere opens the Ask box. Ctrl+Alt+D is the Start-menu shortcut that turns Dash on and off.
const ASK_HOTKEY = 'Control+Alt+A'; // A for Ask; Ctrl+Alt+Space is taken by another app on this laptop
const SHARE_HOTKEY = 'Control+Alt+H';
const PANEL_HOTKEY = 'Control+Alt+P'; // opens the panel for the keyboard
const HANDS_HOTKEY = 'Control+Alt+K'; // hands-free on and off
const VOICE_HOTKEY = 'Control+Alt+J'; // speak a command, no wake word
function registerHotkey() {
  const { globalShortcut } = require('electron');
  const openAskBox = () => {
    win.setIgnoreMouseEvents(false);
    win.focus();
    win.webContents.focus();
    win.webContents.send('ask-open');
  };
  const ok = globalShortcut.register(ASK_HOTKEY, openAskBox);
  ipcMain.on('focus-ask', openAskBox); // spoken "ask Claude"
  if (!ok) fs.appendFileSync(path.join(app.getPath('userData'), 'dash.log'), `${new Date().toISOString()} ${ASK_HOTKEY} is taken by another app\n`);
  if (!globalShortcut.register(PANEL_HOTKEY, () => { win.setIgnoreMouseEvents(false); win.focus(); win.webContents.focus(); win.webContents.send('panel-open'); })) logLine(`${PANEL_HOTKEY} is taken by another app`);
  if (!globalShortcut.register(HANDS_HOTKEY, () => tellVoice('session toggle'))) logLine(`${HANDS_HOTKEY} is taken by another app`);
  if (!globalShortcut.register(VOICE_HOTKEY, () => tellVoice('listen'))) logLine(`${VOICE_HOTKEY} is taken by another app`);
  // Ctrl+Alt+H flips "hide from screen share".
  if (!globalShortcut.register(SHARE_HOTKEY, () => setShareHide(storeRead('settings')?.hideShare === false)))
    fs.appendFileSync(path.join(app.getPath('userData'), 'dash.log'), `${new Date().toISOString()} ${SHARE_HOTKEY} is taken by another app\n`);
  app.on('will-quit', () => globalShortcut.unregisterAll());
}

ipcMain.handle('standup:gather', () => gatherStandup());
ipcMain.handle('standup:generate', (_e, notes) => generateStandup(String(notes)));
ipcMain.handle('standup:last', () => { try { return JSON.parse(fs.readFileSync(STANDUP_FILE(), 'utf8')); } catch { return null; } });

// ---- Local API ----
// Requiring application/json blocks drive-by POSTs from web pages (they would need a CORS preflight we never answer).

const POSTS = { '/event': alert, '/hook': onHook, '/usage': onUsage, '/permission': onPermission };

http.createServer((req, res) => {
  const handler = req.method === 'POST' && POSTS[req.url];
  if (handler) {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return res.writeHead(415).end();
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      let data;
      try { data = JSON.parse(body); } catch { return res.writeHead(400).end('bad json'); }
      if (handler === onPermission) return onPermission(data, res); // answers later, after your click
      res.writeHead(204).end();
      handler(data);
    });
    return;
  }
  if (req.url === '/standup') return gatherStandup().then(t => res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(t));
  if (req.url === '/state') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state()));
  res.writeHead(req.url === '/health' ? 200 : 404).end();
}).listen(PORT, '127.0.0.1');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // sounds play without a click first
// Dash plays no media itself: skip Chromium's media-key and media-session services (they also compete with Spotify for media keys).
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');
// GPU acceleration stays on: measured 2026-12-01, software rendering used 43 MB less memory but 60% more CPU.

app.whenReady().then(() => {
  prFile = path.join(app.getPath('userData'), 'prs.json');
  try { prs = JSON.parse(fs.readFileSync(prFile, 'utf8')); } catch {}
  createWindow();
  refreshAll();
  setInterval(refreshAll, 5 * 60e3);
  startHelper();
  checkStack();
  setInterval(checkStack, 15000);
  pollClaudeUsage();
  setInterval(pollClaudeUsage, 5 * 60e3);
  setTimeout(readHourly, 5000);
  setInterval(readHourly, 5 * 60e3);
  readWispr();
  setInterval(readWispr, 60e3);
  setInterval(checkMeetings, 15e3);
  startCalendar();
  loadAppIcons();
  registerHotkey();
  loadStartApps();
  startContributions();
  startVoice();
  // Start with Windows. In dev this registers electron.exe plus this folder; a packaged build registers itself.
  app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] });
});
app.on('window-all-closed', () => app.quit());
