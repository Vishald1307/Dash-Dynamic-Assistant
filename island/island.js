const $ = id => document.getElementById(id);
const pill = $('pill'), clock = $('clock'), dots = $('dots'), title = $('title'), body = $('body');
const panel = $('panel'), sessionsEl = $('sessions'), prsEl = $('prs');

// Spring easing as a CSS linear() curve: sample an underdamped spring (damping ratio < 1) until its envelope settles to 0.1%.
function spring(stiffness = 350, damping = 26, mass = 1) {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const wd = w0 * Math.sqrt(1 - zeta * zeta);
  const x = t => 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t));
  const T = Math.log(1000) / (zeta * w0);
  const pts = Array.from({ length: 41 }, (_, i) => x(T * i / 40).toFixed(4));
  pts[40] = '1';
  return { ease: `linear(${pts.join(',')})`, ms: Math.round(T * 1000) };
}
// Opening settles without a bounce; only a pill you just dragged and dropped bounces.
for (const [name, s] of [['', spring(350, 35)], ['-drop', spring()]]) {
  pill.style.setProperty(`--spring${name}`, s.ease);
  pill.style.setProperty(`--spring${name}-ms`, s.ms + 'ms');
}

let dockEdge = 'top', dragging = false; // dock edge comes from main with each state push
let asking = false;                      // the Ask box is open
let listening = false;                   // waiting for a spoken command
let lastMode = 'idle';
const vertical = () => dockEdge === 'left' || dockEdge === 'right';

function tick() {
  const t =new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  clock.textContent = vertical() ? t.replace(/\s?[AP]M$/i, '') : t; // an upright pill is only 34px wide
}
tick();
setInterval(tick, 10000);

// ---- mode: permission prompt beats typing beats alert beats panel beats idle ----

let current = null, hovering = false, typing = false, timer = null;
let pinned = false; // opened from the keyboard: stays open until Escape or another window
const queue = [];
const idleIn = $('idle-in'), sub = $('sub'), icon = $('icon'), actions = $('actions');

// Resting: nothing happened for REST_MS (no hover, no alert). Only then does a docked pill tuck half away.
const REST_MS = 8000;
let resting = false, restTimer = null;
function wake() {
  resting = false;
  clearTimeout(restTimer);
  restTimer = setTimeout(() => { resting = true; render(); }, REST_MS);
}

let floor = 0; // tallest the open tab has been: a panel under your mouse grows but never shrinks
function render() {
  const inTab = listening && lastMode === 'panel' && !$('tab-voice').hidden; // the open Voice tab shows it itself
  const mode = dragging ? 'drag' : current?.prompt ? 'alert' : asking || (listening && !inTab) ? 'ask' : inTab || typing || pinned ? 'panel' : current ? 'alert' : hovering ? 'panel' : 'idle';
  const sunk = mode === 'idle' && resting && !hovering && !dragging && dockEdge !== 'free';
  // Rows stagger in only when the panel opens, not on every state refresh.
  if (mode === 'panel' && lastMode !== 'panel') {
    panel.classList.remove('enter');
    void panel.offsetWidth; // restart the animation
    panel.classList.add('enter');
    setTimeout(() => panel.classList.remove('enter'), 600);
  }
  const place = listening && !inTab ? $('ask') : $('voice-home'); // one set of words, shown in the bubble or in the tab
  if ($('voice-view').parentNode !== place) place.append($('voice-view'));
  const dropped = lastMode === 'drag' && mode !== 'drag';
  lastMode = mode;
  const tall = mode === 'alert' && (current?.prompt || current?.kind === 'meeting'); // cards with buttons
  pill.className = mode + (dropped ? ' dropped' : '') + (tall ? ' prompt' : '') +(hovering && mode === 'idle' ? ' hover' : '') + (sunk ? ' sunk' : '');
  // The idle pill grows to fit its dots and usage, never below the base size. Docked left or right it
  // stands upright, so the long side runs along the screen edge.
  const grow = hovering ? 14 : 0;
  if (mode === 'drag') {
    pill.style.width = pill.style.height = ''; // the .drag class sizes the circle
  } else if (mode === 'idle' && vertical()) {
    pill.style.width = '';
    pill.style.height = Math.max(64, idleIn.offsetHeight + 28) + grow + 'px';
  } else {
    pill.style.width = mode === 'idle' ? Math.max(116, idleIn.offsetWidth + 28) + grow + 'px' : ''; // compact, Wispr Flow sized
    if (mode === 'panel') pill.style.height = (floor = Math.max(floor, vertical() ? 150 : 0, Math.min(panel.offsetHeight, 480))) + 'px';
    else { floor = 0; pill.style.height = ''; }
  }
}

new ResizeObserver(() => { if (lastMode === 'panel') render(); }).observe(panel);

// SVG built with DOM calls (the page's CSP allows no inline markup injection).
function svg(tag, attrs, ...kids) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  n.append(...kids);
  return n;
}

// App marks for message popups. Slack and WhatsApp are drawn here because Windows does not hand out
// Slack's logo; other apps use the logo Windows provides, when it has one.
const APP_LOGOS = {
  Slack: () => svg('svg', { viewBox: '0 0 24 24', width: 30, height: 30 },
    svg('rect', { x: 8, y: 2, width: 4, height: 11, rx: 2, fill: '#36C5F0' }),
    svg('rect', { x: 11, y: 8, width: 11, height: 4, rx: 2, fill: '#2EB67D' }),
    svg('rect', { x: 12, y: 11, width: 4, height: 11, rx: 2, fill: '#ECB22E' }),
    svg('rect', { x: 2, y: 12, width: 11, height: 4, rx: 2, fill: '#E01E5A' })),
  WhatsApp: () => svg('svg', { viewBox: '0 0 24 24', width: 30, height: 30 },
    svg('path', { fill: '#25D366', d: 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z' }),
    svg('path', { fill: '#fff', d: 'M8.6 7.3c.2-.4.4-.4.7-.4h.6c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .6l-.5.7c-.1.2-.2.3 0 .6.5.9 1.6 2 2.6 2.5.3.1.4.1.6-.1l.7-.8c.2-.2.3-.2.6-.1l1.9.9c.3.1.4.2.4.4 0 .5-.2 1.4-.9 1.8-.6.4-1.6.6-3.6-.3-2.4-1-4-3.4-4.2-3.6-.2-.2-1-1.3-1-2.5s.6-1.8.8-2z' })),
};

// The installed app's own icon first (genuine logo), then Windows' notification logo, then the drawn fallback.
function appMark(ev) {
  const key = Object.keys(APP_LOGOS).find(k => (ev.app || '').startsWith(k)); // "WhatsApp Beta" too
  const real = key && assets.appIcons?.[key.toLowerCase()];
  if (real) return Object.assign(el('img', 'app-logo'), { src: real });
  if (ev.logo) return Object.assign(el('img', 'app-logo'), { src: ev.logo });
  return key ? APP_LOGOS[key]() : null;
}

function next() {
  wake();
  clearTimeout(timer);
  current = queue.shift() || null;
  if (current) {
    title.textContent = current.title || 'Dash';
    body.textContent = current.body || '';
    sub.textContent = current.sub || '';
    pill.dataset.kind = current.kind || 'info';
    const mark = current.kind === 'toast' ? appMark(current) : current.claude ? useIcon('i-claude', 'big') : null;
    icon.replaceChildren(...(mark ? [mark] : []));
    actions.replaceChildren(...(current.prompt ? [
      answerButton('Deny', 'deny', current.prompt),
      answerButton('Allow', 'allow', current.prompt),
    ] : current.kind === 'meeting' ? [
      current.link ? actionButton('Join', 'allow', () => window.dash.open(current.link))
        : actionButton('Open calendar', 'allow', () => window.dash.open(CALENDAR_URL)),
      actionButton('Record with Grain', 'deny', () => window.dash.grain()),
    ] : []));
    if (current.kind === 'meeting') icon.replaceChildren(useIcon('i-calendar', 'big'));
    if (current.prompt) window.dash.setInteractive(true); // buttons must take clicks even before you hover
    else timer = setTimeout(next, current.ms || 5000);    // prompts stay until answered or expired
  }
  render();
}

function actionButton(text, style, fn, closes = true) {
  const b = el('button', 'answer ' + style, text);
  b.addEventListener('click', e => { e.stopPropagation(); fn(); if (closes) next(); });
  return b;
}
// Prompt cards close when main confirms the answer (prompt-closed), not on click.
const answerButton = (text, behavior, id) => actionButton(text, behavior, () => window.dash.answer(id, behavior), false);

// <svg><use href="#i-name"/></svg> from the icon set in index.html.
function useIcon(id, cls = '') {
  const u = svg('use', { href: '#' + id });
  return svg('svg', { class: 'ic ' + cls }, u);
}

window.dash.onPromptClosed(id => {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].prompt === id) queue.splice(i, 1);
  if (current?.prompt === id) {
    if (!hovering && !typing) window.dash.setInteractive(false);
    next();
  }
});

// ---- sounds: synthesized, no audio files ----

// The audio context opens only when a sound plays and closes after a few quiet seconds, so Dash does not
// hold the audio device (and Chromium's audio process) open all day. A fresh one also replaces a broken one.
let audio = null, audioRetryAt = 0, audioCloseTimer = null;
function newAudio() {
  const a = new AudioContext();
  a.onerror = () => { // at most one retry per 30 s, so a device that keeps failing cannot loop
    if (Date.now() < audioRetryAt) return;
    audioRetryAt = Date.now() + 30000;
    audio = null; // the next sound opens a fresh one
  };
  return a;
}
// [frequency Hz, start s, length s, waveform]
const SOUNDS = {
  done:    [[784, 0, .16, 'sine'], [1047, .1, .18, 'sine'], [1568, .2, .38, 'sine']],  // bright rising chime
  waiting: [[880, 0, .14, 'sine'], [880, .22, .22, 'sine']],                          // two gentle pings
  prompt:  [[880, 0, .14, 'sine'], [880, .22, .22, 'sine']],
  failed:  [[392, 0, .22, 'triangle'], [294, .18, .26, 'triangle'], [196, .38, .45, 'triangle']], // falling tones
};

// Mute is a per-machine convenience, so localStorage is enough.
let muted = false;
try { muted = localStorage.getItem('dash.muted') === '1'; } catch {}
const muteBtn = $('mute');
const drawMute = () => {
  muteBtn.replaceChildren(useIcon(muted ? 'i-mute' : 'i-sound'));
  muteBtn.title = muted ? 'Sounds off' : 'Sounds on';
  muteBtn.setAttribute('aria-pressed', muted);
  muteBtn.classList.toggle('off', muted);
};
drawMute();
muteBtn.addEventListener('click', () => {
  muted = !muted;
  try { localStorage.setItem('dash.muted', muted ? '1' : '0'); } catch {}
  drawMute();
});

function play(kind) {
  const notes = SOUNDS[kind];
  if (!notes || muted) return;
  if (!audio || audio.state === 'closed') audio = newAudio();
  if (audio.state === 'suspended') audio.resume();
  clearTimeout(audioCloseTimer);
  audioCloseTimer = setTimeout(() => { audio?.close(); audio = null; }, 5000);
  const t0 = audio.currentTime + .02;
  for (const [freq, start, len, type] of notes) {
    const osc = audio.createOscillator(), gain = audio.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + start);
    gain.gain.linearRampToValueAtTime(.18, t0 + start + .015);
    gain.gain.exponentialRampToValueAtTime(.0001, t0 + start + len);
    osc.connect(gain).connect(audio.destination);
    osc.start(t0 + start);
    osc.stop(t0 + start + len + .05);
  }
}

function handleEvent(ev) {
  if (ev.kind !== 'toast') play(ev.kind); // the app itself already chimes for its toasts
  if (ev.prompt) queue.unshift(ev); else queue.push(ev); // a permission prompt jumps the queue
  if (!current || (ev.prompt && !current.prompt)) next();
}
window.dash.onEvent(handleEvent);

pill.addEventListener('click', e => { if (!dragging && current && !current.prompt && !e.target.closest('button')) next(); });
// Changing tab can resize the panel away from the mouse, so it stays open for a moment after a tab click.
let inside = false, holdTimer = null;
const leave = () => { if (!typing && !dragging) window.dash.setInteractive(false); hovering = false; wake(); render(); };
function hold() { clearTimeout(holdTimer); holdTimer = setTimeout(() => { holdTimer = null; if (!inside) leave(); }, 2500); }
pill.addEventListener('mouseenter', () => { inside = true; window.dash.setInteractive(true); hovering = true; wake(); render(); });
// While dragging, the whole window keeps taking the mouse so the drop (mouseup) is never missed.
pill.addEventListener('mouseleave', () => { inside = false; if (!holdTimer) leave(); });
wake();

// Icon-only buttons get their tooltip text as an accessible name too.
for (const b of document.querySelectorAll('button[title]')) if (!b.hasAttribute('aria-label')) b.setAttribute('aria-label', b.title);

// ---- tabs ----

function openTab(name) {
  for (const x of document.querySelectorAll('.tab')) { x.classList.toggle('on', x.dataset.tab === name); x.setAttribute('aria-current', x.dataset.tab === name ? 'page' : 'false'); }
  for (const x of document.querySelectorAll('#view > section')) x.hidden = x.id !== 'tab-' + name;
  $('view').scrollTop = 0;
  closeUndo(); // Undo belongs to the tab where you removed something
  panel.classList.toggle('on-music', name === 'music'); // hide the mini player while the full one shows
  floor = 0;
  render();
}
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => { hold(); openTab(t.dataset.tab); });

// ---- local task board ----

const STAGES = [
  ['planning', 'Planning'], ['development', 'Development'], ['staging', 'Staging'],
  ['blocked', 'Blocked'], ['pending', 'Pending deploy'], ['completed', 'Completed'],
];
const LABEL = Object.fromEntries(STAGES);
// First match wins, so "deploy blocked on Sam" lands in Blocked.
const RULES = [
  [/\b(blocked|blocker|waiting (on|for)|depends on|stuck)\b/i, 'blocked'],
  [/\b(pending deploy\w*|deploy\w*|release|ship)\b/i, 'pending'],
  [/\b(staging|on stage|qa)\b/i, 'staging'],
  [/\b(done|completed|finished|closed)\b/i, 'completed'],
  [/\b(working on|in progress|implement\w*|develop\w*|coding|fixing)\b/i, 'development'],
];
const pickStage = text => { // "not done" is not done
  const t = text.replace(/\b(?:not|no longer|isn't)\s+(?:yet\s+)?\w+/gi, '');
  return (RULES.find(([re]) => re.test(t)) || [null, 'planning'])[1];
};

const input = $('task-input'), hint = $('hint'), lanes = $('lanes');
let tasks = [];

function saveTasks() { window.dash.saveTasks(tasks); drawTasks(); }

function moveTo(task, k) {
  if (task && task.stage !== k) {
    if (k === 'blocked') task.from = task.stage; // where it goes back to
    task.stage = k;
    task.moved = Date.now();
  }
  saveTasks();
}

function removeTask(t) {
  tasks = tasks.filter(x => x !== t);
  saveTasks();
  offerUndo(`Deleted "${t.title}"`, () => { tasks.push(t); saveTasks(); });
}

// Blocked is not a step on the line: a blocked task keeps its place and turns red.
const LINE = STAGES.filter(([k]) => k !== 'blocked');
const placeOf = t => Math.max(0, LINE.findIndex(([k]) => k === (t.stage === 'blocked' ? t.from : t.stage)));

// One row per task: click a dot to move it, or select the row and use the left and right arrows.
function taskRow(t) {
  const li = el('li', 'task ' + t.stage), at = placeOf(t), blocked = t.stage === 'blocked';
  const refocus = () => lanes.querySelector(`[data-id="${t.id}"]`)?.focus();
  li.dataset.id = t.id;
  li.tabIndex = 0;
  li.title = t.title;
  li.setAttribute('aria-label', `${t.title}, ${LABEL[t.stage]}. Left and right arrows move it, Delete removes it`);
  const words = el('span', 'task-words');
  words.append(el('b', null, t.title), el('span', null, `${LABEL[t.stage]}, ${ago(t.moved || t.added)}`));
  const line = el('span', 'task-line');
  line.append(...LINE.map(([k, label], i) => {
    const dot = button('', () => moveTo(t, k), `Move to ${label}`);
    dot.className = (i <= at ? 'on' : '') + (i === at ? ' at' : '');
    dot.tabIndex = -1; // the arrow keys do this without five stops per row
    return dot;
  }));
  const block = button('', () => moveTo(t, blocked ? LINE[at][0] : 'blocked'), blocked ? `Unblock ${t.title}` : `Mark ${t.title} as blocked`);
  block.classList.add('block');
  block.setAttribute('aria-pressed', blocked);
  li.append(words, line, block, button(REMOVE, () => removeTask(t), `Delete ${t.title}`));
  li.addEventListener('keydown', e => {
    if (e.target !== li) return;
    if (e.key === 'Delete') return removeTask(t);
    const to = LINE[at + ({ ArrowRight: 1, ArrowLeft: -1 }[e.key] || NaN)];
    if (!to) return;
    e.preventDefault();
    moveTo(t, to[0]);
    refocus();
  });
  return li;
}

// Open tasks newest first, so a row stays under the mouse while it moves. Completed ones fold away.
let showDone = false;
function drawTasks() {
  const sorted = [...tasks].sort((a, b) => b.added - a.added), done = sorted.filter(t => t.stage === 'completed');
  const open = el('ul');
  open.append(...sorted.filter(t => t.stage !== 'completed').map(taskRow));
  lanes.replaceChildren(open);
  if (!tasks.length) open.append(el('li', 'meta', 'No tasks. Type one above.'));
  if (done.length) {
    const fold = el('details', 'done-fold'), list = el('ul');
    list.append(...done.map(taskRow));
    fold.open = showDone;
    fold.addEventListener('toggle', () => { showDone = fold.open; });
    fold.append(el('summary', null, `${done.length} completed`), list);
    lanes.append(fold);
  }
  render();
}

// Typing in any text field keeps the panel open, even when the mouse leaves it.
for (const f of document.querySelectorAll('#panel input, #panel textarea')) {
  f.addEventListener('mousedown', () => window.dash.takeKeys());
  f.addEventListener('focus', () => { typing = true; window.dash.setInteractive(true); window.dash.takeKeys(); render(); });
  f.addEventListener('blur', () => { typing = false; if (!hovering) window.dash.setInteractive(false); render(); });
}
input.addEventListener('keydown', e => {
  if (e.key === 'Escape') return input.blur();
  if (e.key !== 'Enter' || !input.value.trim()) return;
  const title = input.value.trim();
  const t = { id: Date.now(), title, stage: pickStage(title), added: Date.now() };
  tasks.push(t);
  input.value = '';
  hint.textContent = `Added to ${LABEL[t.stage]}`;
  saveTasks();
  lanes.querySelector(`[data-id="${t.id}"]`).classList.add('new'); // shows where Dash put it
});

window.dash.getTasks().then(list => { tasks = list; drawTasks(); });

// ---- sessions and PRs ----

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// One Undo bar for everything that can be removed. It stays 8 seconds.
let undoFn = null, undoTimer = null;
function closeUndo() { clearTimeout(undoTimer); undoFn = null; $('undo').hidden = true; }
function offerUndo(text, fn) {
  closeUndo();
  undoFn = fn;
  $('undo-text').textContent = text;
  $('undo').hidden = false;
  undoTimer = setTimeout(closeUndo, 8000);
}
$('undo-btn').addEventListener('click', e => { e.stopPropagation(); const fn = undoFn; closeUndo(); fn?.(); });

// A problem with what you typed shows right under the box, and your text stays in it.
function fieldError(box, text) {
  let n = box.nextElementSibling;
  if (!n?.classList.contains('field-err')) { n = el('div', 'field-err'); n.setAttribute('role', 'alert'); box.after(n); }
  n.textContent = text;
  box.classList.add('no');
  box.setAttribute('aria-invalid', 'true');
  box.addEventListener('input', () => { n.remove(); box.classList.remove('no'); box.removeAttribute('aria-invalid'); }, { once: true });
}

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 2880 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd';
}

// label: what a screen reader says, e.g. "Delete Fix login". REMOVE draws the cross icon.
const REMOVE = Symbol('remove');
function button(text, onClick, label) {
  const b = el('button', 'btn', text === REMOVE ? null : text);
  if (text === REMOVE) { b.append(useIcon('i-x', 'sm')); b.classList.add('x'); }
  if (label) { b.setAttribute('aria-label', label); b.title = label; }
  b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
  return b;
}

const ORDER = { waiting: 0, failed: 1, working: 2, done: 3, idle: 4 };
const STATE_TEXT = { waiting: 'Needs you', failed: 'Failed', working: 'In progress', done: 'Completed', idle: 'Idle' };

function sessionRow(x) {
  const name = x.title || x.topic || x.folder, p = x.progress?.total ? x.progress : null;
  const li = el('li', 'session ' + x.state), words = el('div', 'grow two');
  const about = [x.folder, x.model && prettyModel(x.model) + (x.effort ? ' ' + x.effort : ''), x.context && `${Math.round(100 * x.context / contextWindow(x.model))}% context`];
  words.append(el('b', null, name), el('span', null, p ? (x.state === 'done' ? `All ${p.total} steps done` : `Step ${p.step} of ${p.total}: ${p.text}`) : about.filter(Boolean).join(' · ')));
  li.title = [name, ...about].filter(Boolean).join('\n');
  li.append(el('i', 'dot ' + x.state), words, el('span', 'chip ' + x.state, STATE_TEXT[x.state]), el('span', 'meta', ago(x.updated)),
    button(REMOVE, () => window.dash.dismissSession(x.id), `Hide ${name} until its next prompt`));
  return li;
}

// Running, Earlier or Ask Claude. Earlier chats are read from disk only when you ask for them.
function showChats(what) { // 'now', 'old' or 'ask'
  for (const k of ['now', 'old', 'ask']) $('chats-' + k).setAttribute('aria-pressed', k === what);
  sessionsEl.hidden = what !== 'now';
  $('earlier').hidden = what !== 'old';
  $('chat').hidden = what !== 'ask';
  $('chat-clear').hidden = what !== 'ask' || !$('chat-log').children.length;
  $('tab-claude').classList.toggle('asking', what === 'ask');
  floor = 0;
  render();
  // Asked for here too: a page without the keyboard gets no focus event from focus().
  if (what === 'ask') { window.dash.takeKeys(); $('chat-input').focus(); }
  if (what === 'old') window.dash.earlierChats().then(list => $('earlier').replaceChildren(...(list.length ? list.map(c => {
    const li = el('li', 'session');
    li.title = c.title;
    li.append(el('span', 'grow', c.title), el('span', 'meta', `${ago(c.at)} ago`));
    return li;
  }) : [el('li', 'empty', 'No named chats in the last 14 days.')])), () => $('earlier').replaceChildren(el('li', 'empty', 'Could not read earlier chats.')));
}
$('prs-refresh').addEventListener('click', () => window.dash.refreshPrs());
for (const k of ['now', 'old', 'ask']) $('chats-' + k).addEventListener('click', () => showChats(k));
const PR_TEXT = { create: 'To create', open: 'Open', merged: 'Merged', deployed: 'Deployed', unknown: 'No clone' };
const PR_FLOW = ['create', 'open', 'merged', 'deployed']; // the summary row, in lifecycle order
// Bitbucket or GitHub logo, repo, and how far the PR is. The row itself opens the PR (or its create page).
function prRow(p) {
  const li = el('li', 'pr ' + p.status);
  const name = p.number ? `${p.repo} #${p.number}` : `${p.repo}: ${p.branch}`;
  const host = p.url.includes('bitbucket.org') ? 'bitbucket' : 'github';
  const main = el('button', 'pr-main'), words = el('span', 'pr-words'), track = el('span', 'pr-track'), logo = el('span', 'host ' + host);
  const step = PR_FLOW.indexOf(p.status);
  logo.append(useIcon('i-' + host));
  words.append(el('b', null, p.repo), el('span', null, [lastState?.layers?.[p.repo], p.number ? `#${p.number}` : p.branch].filter(Boolean).join(' · ')));
  track.append(el('b', null, PR_TEXT[p.status] || p.status), ...PR_FLOW.map((_, i) => el('i', i <= step ? 'on' : '')));
  main.append(logo, words, track);
  main.title = p.branch ? `${name} (${p.branch})` : name;
  main.setAttribute('aria-label', `${p.number ? 'Open' : 'Create'} ${name} on ${host === 'github' ? 'GitHub' : 'Bitbucket'}. ${PR_TEXT[p.status] || p.status}`);
  main.addEventListener('click', () => window.dash.open(p.url));
  const copy = button('', () => { window.dash.copy(p.url); flash('Link copied', p.url); }, `Copy link to ${name}`);
  copy.classList.add('x');
  copy.append(useIcon('i-copy', 'sm'));
  li.append(main, copy,
    button(REMOVE, () => { window.dash.dismissPr(p.url); offerUndo(`Removed ${name}`, () => window.dash.restorePr(p.url)); }, `Remove ${name}`));
  return li;
}

function draw(st) {
  if (st.assetsVersion !== assetsSeen) { // images changed: fetch them once, then redraw with them
    assetsSeen = st.assetsVersion;
    window.dash.getAssets().then(a => { assets = a || {}; draw(lastState || st); });
  }
  const sessions = st.sessions.slice().sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.updated - a.updated);

  dots.replaceChildren(...sessions.slice(0, 6).map(x => el('i', 'dot ' + x.state)));
  drawUsage(st.usage, st.wispr);
  drawClaude(st);
  drawMeetings(st.meetings || [], st.calendar || {});
  drawContributions(st.github);
  $('vpn-card').classList.toggle('on', !!st.vpn);
  $('vpn-text').textContent = st.vpn ? 'Connected' : 'Not connected';
  $('vpn').textContent = st.vpn ? 'Show' : 'Connect';
  $('vpn').title = st.vpn ? 'Shows the OpenVPN window, where you can disconnect' : 'Connects with OpenVPN';
  drawLastApp();
  for (const b of document.querySelectorAll('#launchers .app')) {
    const icon = assets.appIcons?.[b.dataset.app];
    if (icon && b.querySelector('img').src !== icon) { b.querySelector('img').src = icon; b.classList.add('has-icon'); }
  }
  if (st.dock && st.dock.edge !== dockEdge) {
    dockEdge = st.dock.edge;
    document.body.dataset.dock = dockEdge;
    tick();
    wake();
  }
  if (st.dock?.ax != null) setAnchor(st.dock.ax, st.dock.ay);
  drawMedia(st.media);
  drawPrivacy(st.privacy);
  drawDev(st);

  sessionsEl.replaceChildren(...(sessions.length ? sessions.map(sessionRow) : [el('li', 'empty', 'No chat running. One shows up here with its next prompt.')]));
  $('chats-now').textContent = sessions.length ? `Running ${sessions.length}` : 'Running';

  // One group per feature (the chat name), newest feature first: "Email draft: Signals" then Frontend, Backend, API rows.
  const features = new Map();
  for (const p of st.prs) features.set(p.title, [...(features.get(p.title) || []), p]);
  // Summary: how many PRs sit at each step that has any, e.g. "To create 1  Open 2  Deployed 5".
  $('prs-sum').replaceChildren(...PR_FLOW.map(s => [s, st.prs.filter(p => p.status === s).length]).filter(([, n]) => n).map(([s, n]) => el('span', 'chip ' + s, `${PR_TEXT[s]} ${n}`)));
  $('prs-when').textContent = st.prsBusy ? 'Looking through your chats and repos' : st.prsCheckedAt ? `checked ${ago(st.prsCheckedAt)}${Date.now() - st.prsCheckedAt < 3e4 ? '' : ' ago'}` : '';
  $('prs-blocked').hidden = !st.prsBlocked?.length || st.prsBusy;
  $('prs-blocked').textContent = `No access to ${(st.prsBlocked || []).join(', ')}, so its PRs are not here.`;
  $('prs-refresh').disabled = !!st.prsBusy;
  $('prs-refresh').textContent = st.prsBusy ? 'Checking' : 'Refresh';
  prsEl.replaceChildren(...(st.prs.length ? [...features].flatMap(([title, list]) => {
    const done = list.filter(p => p.status === 'deployed').length;
    const head = el('li', 'folder feature');
    head.append(el('span', 'grow', title), el('span', null, `${done}/${list.length} deployed`));
    head.title = title;
    return [head, ...list.map(prRow)];
  }) : [el('li', 'empty', st.prsBusy ? 'Looking for your PRs.' : 'No open PRs here. Refresh finds the ones your Claude chats pushed in the last 14 days.')]));

  render();
}

// ---- Claude: logo that codes while a chat works, output per hour, limits ----

const usageEl = $('usage');
const level = p => p >= 90 ? 'high' : p >= 75 ? 'mid' : 'ok';

function drawUsage(u, w) {
  const five = u?.five_hour, week = u?.seven_day;
  usageEl.textContent = five ? Math.round(five.used_percentage) + '%' : '';
  usageEl.className = five ? level(five.used_percentage) : '';
  const meter = (label, pct, value, note, hint) => {
    const m = el('div', 'meter'), head = el('div', 'cc-head'), track = el('div', 'track'), fill = el('i', level(pct || 0));
    head.append(el('span', null, label), el('b', level(pct || 0), value));
    fill.style.width = Math.min(100, pct || 0) + '%';
    track.append(fill);
    m.append(head, track, el('span', 'meter-note', note));
    m.title = hint;
    return m;
  };
  const claude = (label, x) => meter(label, x.used_percentage, Math.round(x.used_percentage) + '%', `resets in ${until(x.resets_at)}`, `Claude limit, ${label.toLowerCase()}`);
  $('cc-meters').replaceChildren(...[
    five && claude('5 hours', five),
    week && claude('Week', week),
    !five && !week && el('div', 'meter wide', 'Claude limits need a login. Run: claude auth login'),
    w && (w.limit ? meter('Wispr', 100 * w.words / w.limit, Math.round(100 * w.words / w.limit) + '%', `${Math.max(0, w.limit - w.words).toLocaleString()} left`, `Wispr Flow: ${w.words.toLocaleString()} of ${w.limit.toLocaleString()} words this week`)
      : meter('Wispr', 0, short(w.words), 'no limit', 'Wispr Flow words this week, paid plan')),
    u?.extra && meter('Extra', 100 * u.extra.used / u.extra.limit, `$${u.extra.used.toFixed(2)}`, `of $${u.extra.limit}`, 'Claude extra credits, used when the plan limits are hit'),
  ].filter(Boolean));
}

// Context window by model: the 5.x models run with 1M tokens; older ones with 200k.
const contextWindow = model => /-5|fable/.test(model || '') ? 1e6 : 2e5;
const prettyModel = m => (m || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/^\w/, c => c.toUpperCase());
const short = n => n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n); // 1M, 1.2M, 224k
const until = sec => {
  const m = Math.max(0, Math.round((sec * 1000 - Date.now()) / 60000));
  return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor(m % 1440 / 60)}h` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};

// Only what changed is touched: replacing the segments on every push would restart their animation.
let segsKey = '', hourlyKey = '';
function drawClaude(st) {
  const all = st.sessions || [], busy = all.filter(s => s.state === 'working').sort((a, b) => b.updated - a.updated);
  const now = busy.find(s => s.progress?.total) || busy[0], p = now?.progress?.total ? now.progress : null;
  const waiting = all.filter(s => s.state === 'waiting').length;
  $('cc').classList.toggle('working', !!now);
  $('cc-state').textContent = now ? (busy.length > 1 ? `Building, ${busy.length} chats` : 'Building') : waiting ? 'Waiting for you' : 'Idle';
  // Which chat: the one that works, else the last one you used.
  const chat = now || all.slice().sort((a, b) => b.updated - a.updated)[0], name = chat ? chat.title || chat.topic || chat.folder : 'No chat running';
  $('cc-name').textContent = name;
  $('cc-step').textContent = p ? `Step ${p.step} of ${p.total}: ${p.text}` : chat ? `${chat.folder}, ${ago(chat.updated)}${ago(chat.updated) === 'now' ? '' : ' ago'}` : `${st.promptsToday || 0} prompts today`;
  $('cc-model').textContent = chat?.model ? [prettyModel(chat.model) + (chat.effort ? ' ' + chat.effort : ''), chat.context && `${Math.round(100 * chat.context / contextWindow(chat.model))}% context`].filter(Boolean).join(' · ') : '';
  $('cc-live').title = [name, p?.text, chat?.context && `Context ${short(chat.context)} of ${short(contextWindow(chat.model))}`].filter(Boolean).join('\n');
  const n = p ? Math.min(p.total, 12) : 8, at = p ? Math.ceil(p.step * n / p.total) - 1 : -1, key = [!!now, !!p, n, at].join();
  if (key !== segsKey) {
    segsKey = key;
    $('cc-segs').className = now && !p ? 'sweep' : ''; // no plan to show: segments run through
    $('cc-segs').replaceChildren(...Array.from({ length: n }, (_, i) => el('i', p && i < at ? 'on' : p && i === at ? 'now' : '')));
  }
  const h = st.hourly || [];
  if (h.join() + new Date().getHours() === hourlyKey) return;
  hourlyKey = h.join() + new Date().getHours();
  const top = Math.max(...h, 1), sum = h.reduce((a, b) => a + b, 0), hour = i => new Date(Date.now() - (h.length - 1 - i) * 36e5).toLocaleTimeString([], { hour: 'numeric' });
  $('cc-total').textContent = h.length ? `${short(sum)} tokens written` : 'reading chats';
  $('cc-axis').firstElementChild.textContent = h.length ? hour(0) : '';
  $('cc-cols').setAttribute('aria-label', `Tokens Claude wrote per hour, last 12 hours, ${short(sum)} in total, most in one hour ${short(top)}`);
  $('cc-cols').replaceChildren(...h.map((v, i) => {
    const c = el('i', i === h.length - 1 ? 'now' : '');
    c.style.setProperty('--h', v / top);
    c.title = `${hour(i)}: ${short(v)} tokens`;
    return c;
  }));
}

// ---- meetings: countdown in the idle pill; blue card, today's others and tomorrow in the Work tab ----

const CALENDAR_URL = 'https://calendar.google.com/calendar/r';
const hm = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const isToday = t => new Date(t).toDateString() === new Date().toDateString();
const dayTime = t => (isToday(t) ? '' : 'Tomorrow ') + hm(t); // the list holds today and tomorrow only
const inTime = ms => { const m = Math.ceil(ms / 60e3); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
let dayKey = '';
function drawMeetings(list, cal) {
  const now = Date.now();
  const nextUp = list.find(m => m.start > now - 5 * 60e3);
  const soon = nextUp && nextUp.start - now < 60 * 60e3;
  $('meet').hidden = !soon;
  if (soon) $('meet-in').textContent = nextUp.start <= now ? 'now' : Math.ceil((nextUp.start - now) / 60e3) + 'm';
  $('meet').title = nextUp ? nextUp.title : '';

  // Rebuilt only when something shown changes, so hover and keyboard focus survive the state pushes.
  const key = JSON.stringify([list, cal, Math.floor(now / 60e3)]);
  if (key === dayKey) return;
  dayKey = key;
  const today = list.filter(m => isToday(m.start)), later = list.filter(m => !isToday(m.start));
  const main = today.find(m => m.start > now - 5 * 60e3) || today[0]; // else one that is still running
  $('next-card').classList.toggle('none', !main);
  $('next-when').textContent = main ? `${hm(main.start)} to ${hm(main.end)}` : 'Meetings';
  $('next-left').textContent = main ? (main.start <= now ? 'Now' : inTime(main.start - now)) : cal.at ? 'All clear' : 'No list yet';
  $('next-title').textContent = main ? main.title : cal.at ? 'No more meetings today' : cal.busy ? 'Reading your calendar' : 'Press refresh below';
  $('next-title').title = main ? main.title : '';
  $('next-card').querySelector('.day-act')?.remove();
  if (main?.link) {
    const act = el('div', 'day-act'), join = button('Join', () => window.dash.open(main.link), `Join ${main.title}`);
    join.className = '';
    act.append(join);
    $('next-card').append(act);
  }
  const rest = today.filter(m => m !== main);
  $('meetings').replaceChildren(...rest.slice(0, 4).map(m => {
    const b = button(null, () => window.dash.open(m.link || CALENDAR_URL), `${m.link ? 'Join' : 'Open calendar for'} ${m.title}`);
    b.className = 'day-meet';
    b.append(el('b', null, m.start <= now ? 'Now' : hm(m.start)), el('span', 'grow', m.title));
    return b;
  }));
  $('cal-next').textContent = (rest.length > 4 ? `${rest.length - 4} more today. ` : '')
    + (later.length ? `Tomorrow: ${later.length}, first at ${hm(later[0].start)}` : cal.at ? 'Nothing tomorrow' : '');
  $('cal-next').title = later.map(m => `${hm(m.start)} ${m.title}`).join('\n');
  const again = button(null, () => window.dash.refreshCalendar(), 'Check calendar again');
  again.append(useIcon('i-redo', 'sm'));
  again.disabled = !!cal.busy;
  const age = cal.at ? ago(cal.at) : '';
  $('cal-state').classList.toggle('bad', !!cal.error && !cal.busy);
  $('cal-state').replaceChildren(cal.busy ? 'Checking...' : cal.error || (age && (age === 'now' ? 'Checked just now' : `Checked ${age} ago`)), again);
}

// The card for the app you opened last from this tab, in a light shade of its own colour.
const APP_TINT = { slack: '#d9a5de', whatsapp: '#7fe0a3', chrome: '#8fb8ff', code: '#7cc8f5', asana: '#ffa3a0', postman: '#ffa77f', grain: '#79dccb' };
let lastApp = { app: 'slack', at: 0 };
try { const l = JSON.parse(localStorage.getItem('last-app')); if (Object.hasOwn(APP_TINT, l.app)) lastApp = { app: l.app, at: +l.at || 0 }; } catch {}
const appTile = app => document.querySelector(`#launchers [data-app="${app}"]`);
function drawLastApp() {
  $('app-last').style.setProperty('--c', APP_TINT[lastApp.app]);
  const icon = assets.appIcons?.[lastApp.app], img = $('app-last').querySelector('img');
  img.hidden = !icon;
  if (icon && img.src !== icon) img.src = icon;
  $('last-name').textContent = appTile(lastApp.app).lastElementChild.textContent;
  const age = lastApp.at ? ago(lastApp.at) : '';
  $('last-when').textContent = !age ? 'Not opened yet' : age === 'now' ? 'Opened just now' : `Opened ${age} ago`;
}
for (const b of document.querySelectorAll('#launchers .app')) b.addEventListener('click', () => {
  lastApp = { app: b.dataset.app, at: Date.now() };
  localStorage.setItem('last-app', JSON.stringify(lastApp));
  drawLastApp();
});
$('last-open').addEventListener('click', () => appTile(lastApp.app).click());
$('vpn').addEventListener('click', async () => {
  const problem = await window.dash.vpn();
  if (problem) handleEvent({ kind: 'failed', title: 'VPN did not open', body: problem, ms: 8000 });
});
$('grain').addEventListener('click', () => window.dash.grain());
for (const b of document.querySelectorAll('#launchers .app')) if (b.id !== 'grain') b.addEventListener('click', () => b.dataset.open ? window.dash.openApp(b.dataset.open) : window.dash.launch(b.dataset.app));
// Search every app in the Start menu while you type. Enter opens the first one.
const appBox = $('app-input'), appFound = $('app-found');
const closeSearch = () => { appBox.value = ''; appBox.blur(); appFound.hidden = true; };
const openFound = async name => { if (await window.dash.openApp(name)) closeSearch(); else fieldError($('app-top'), `"${name}" did not open`); };
appBox.addEventListener('input', async () => {
  const typed = appBox.value.trim();
  const names = typed ? await window.dash.findApps(typed) : [];
  if (appBox.value.trim() !== typed) return; // you typed more meanwhile
  appFound.hidden = !typed;
  appFound.replaceChildren(...names.map((name, i) => {
    const b = el('button', 'found');
    b.append(el('span', null, name), ...(i ? [] : [el('small', null, 'Enter')]));
    b.title = name;
    b.addEventListener('click', () => openFound(name));
    return b;
  }), ...(names.length ? [] : [el('p', 'found-none', `No app called "${typed}"`)]));
});
appBox.addEventListener('keydown', async e => {
  if (e.key === 'Escape') return closeSearch();
  const typed = appBox.value.trim();
  if (e.key === 'Enter' && typed) openFound((await window.dash.findApps(typed))[0] || typed);
});

// ---- drag the island anywhere; drop it near a screen edge to dock it there ----

let downAt = null;
pill.addEventListener('mousedown', e => {
  if (e.button !== 0 || e.target.closest('button, input, textarea, [draggable="true"], select')) return;
  downAt = { x: e.screenX, y: e.screenY };
});
// While dragging, the eyes look where you are heading (up to 2.5px), easing back when you stop.
const face = $('face');
let lastPt = null, look = { x: 0, y: 0 }, lookTimer = null;
function lookAt(dx, dy) {
  look = { x: look.x * .6 + dx * .4, y: look.y * .6 + dy * .4 };
  const clamp = v => Math.max(-1.6, Math.min(1.6, v * .4)); // scaled to the 32px face
  face.style.setProperty('--lx', clamp(look.x) + 'px');
  face.style.setProperty('--ly', clamp(look.y) + 'px');
  clearTimeout(lookTimer);
  lookTimer = setTimeout(() => { look = { x: 0, y: 0 }; face.style.setProperty('--lx', '0px'); face.style.setProperty('--ly', '0px'); }, 250);
}

document.addEventListener('mousemove', e => {
  if (dragging) {
    if (lastPt) lookAt(e.screenX - lastPt.x, e.screenY - lastPt.y);
    lastPt = { x: e.screenX, y: e.screenY };
    return;
  }
  if (!downAt) return;
  if (Math.hypot(e.screenX - downAt.x, e.screenY - downAt.y) > 6) {
    dragging = true;
    lastPt = null;
    window.dash.dragStart();
    render();
  }
});
document.addEventListener('mouseup', () => {
  downAt = null;
  if (!dragging) return;
  lookAt(0, 0);
  window.dash.dragEnd();
  setTimeout(() => {   // after the click that follows mouseup
    dragging = false;
    if (!hovering && !typing) window.dash.setInteractive(false);
    render();
  }, 0);
});

// ---- now playing: art and moving bars in the idle pill, controls on top of the panel ----

function drawMedia(m) {
  drawMusic(m);
  const art = $('art'), now = $('now');
  const src = m?.hasArt ? assets.art : null;
  art.hidden = !src;
  if (src && art.src !== src) { art.src = src; $('now-art').src = src; }
  $('eq').hidden = !m?.playing;
  now.hidden = !m;
  if (m) {
    $('now-title').textContent = m.title;
    $('now-artist').textContent = m.artist || m.app || '';
    $('now-art').hidden = !src;
    $('now-play').replaceChildren(useIcon(m.playing ? 'i-pause-f' : 'i-play-f'));
  }
}
for (const b of document.querySelectorAll('.media')) {
  b.addEventListener('click', e => { e.stopPropagation(); window.dash.media(b.dataset.cmd); });
}

// Mic in use: orange dot. Camera in use: green dot. Same colors as iPhone.
function drawPrivacy(p) {
  const kids = [];
  if (p?.camera?.length) kids.push(Object.assign(el('i', 'dot cam'), { title: 'Camera: ' + p.camera.join(', ') }));
  if (p?.mic?.length) kids.push(Object.assign(el('i', 'dot mic'), { title: 'Microphone: ' + p.mic.join(', ') }));
  $('privacy').replaceChildren(...kids);
}

// ---- Dev tab ----

// The local stack as a map. Names, places and lines come from private/config.js.
const NODE_W = 126, NODE_H = 38, COL = 156, ROW = 40;
// The same picture as on GitHub: a square per day, a column per week, Sunday on top. GH_WEEKS fit the width;
// the arrows move four weeks (about a month) at a time.
const GH_WEEKS = 25;
let ghKey = '', ghBack = 0; // ghBack: how many weeks before the newest
function drawContributions(gh) {
  const key = JSON.stringify([gh?.at, gh?.error, gh?.busy, gh?.days?.length, ghBack]);
  if (key === ghKey) return;
  ghKey = key;
  const days = gh?.days || [], first = days.length ? new Date(days[0][0] + 'T00:00').getDay() : 0;
  const weeks = Math.ceil((days.length + first) / 7), furthest = Math.max(0, weeks - GH_WEEKS);
  $('gh-again').textContent = gh?.busy ? 'Checking...' : 'Refresh';
  $('gh-again').disabled = !!gh?.busy;
  $('gh-again').title = gh?.at ? `Checked ${ago(gh.at) === 'now' ? 'just now' : ago(gh.at) + ' ago'}` : '';
  ghBack = Math.max(0, Math.min(ghBack, furthest));
  $('gh-prev').disabled = ghBack >= furthest;
  $('gh-next').disabled = !ghBack;
  $('gh-graph').hidden = !days.length;
  $('gh-count').textContent = gh?.error || (days.length ? '' : 'Loading...');
  $('gh-count').title = gh?.error || '';
  if (!days.length) return;
  const from = Math.max(0, weeks - GH_WEEKS - ghBack), boxes = [];
  let month = '', last = -9;
  days.forEach(([date, lvl, n], i) => {
    const col = Math.floor((i + first) / 7) - from;
    if (col < 0 || col >= GH_WEEKS) return;
    const day = new Date(date + 'T00:00'), name = day.toLocaleDateString('en', { month: 'short' });
    if (name !== month && col < GH_WEEKS - 1 && col - last > 1) { // a month name sits over the first week it is in
      const label = el('span', null, name);
      label.style.gridColumnStart = col + 1;
      boxes.push(label);
      last = col;
    }
    month = name;
    const box = el('i', 'l' + lvl);
    box.style.gridArea = `${(i + first) % 7 + 2} / ${col + 1}`;
    box.title = `${n || 'No'} contribution${n === 1 ? '' : 's'} on ${day.toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short' })}`;
    boxes.push(box);
  });
  $('gh-graph').replaceChildren(...boxes);
}
for (const [id, by] of [['gh-prev', 4], ['gh-next', -4]]) $(id).addEventListener('click', () => { ghBack += by; drawContributions(lastState?.github); });
$('gh-again').addEventListener('click', () => window.dash.refreshContributions());
let stackKey = '';
function drawDev(st) {
  const { nodes: NODES = {}, edges: EDGES = [] } = st.stackMap || {};
  const key = JSON.stringify([st.stack, st.starting]);
  if (key === stackKey) return;
  stackKey = key;
  $('stack').hidden = $('stack-title').hidden = !Object.keys(NODES).length; // no services in private/config.js
  const up = new Map((st.stack || []).map(s => [s.port, s.up]));
  const canStop = new Set((st.stack || []).filter(s => s.canStop).map(s => s.port));
  $('stack-count').textContent = `${[...up.values()].filter(Boolean).length} of ${up.size} on`;
  const x = p => NODES[p][1] * COL, y = p => NODES[p][2] * ROW;
  const lines = EDGES.map(([a, b]) => {
    const same = NODES[a][1] === NODES[b][1];
    const x1 = x(a) + (same ? NODE_W / 2 : NODE_W), y1 = y(a) + (same ? NODE_H : NODE_H / 2);
    const x2 = same ? x1 : x(b), y2 = y(b) + (same ? 0 : NODE_H / 2), bend = same ? 0 : 17;
    // Same column with a box in between: go around it on the left.
    const d = same && Math.abs(y(a) - y(b)) > ROW ? `M${x(a)} ${y(a) + NODE_H / 2}c-15 6 -15 ${2 * ROW - 6} 0 ${2 * ROW}` : `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
    // red: something running needs a part that is off
    return svg('path', { class: up.get(a) && up.get(b) ? 'on' : up.get(a) ? 'cut' : '', d });
  });
  const nodes = Object.entries(NODES).map(([port, [name, , , page]]) => {
    const p = +port, on = up.get(p), wait = (st.starting || []).includes(p);
    const does = on ? (page ? 'Open' : '') : 'Start', n = el('div', 'node' + (on ? ' on' : ''));
    n.style.left = x(p) + 'px';
    n.style.top = y(p) + 'px';
    n.title = `localhost:${p}`;
    const main = el(does && !wait ? 'button' : 'div', 'node-main');
    main.append(el('b', null, name), el('span', does ? 'does' : '', wait ? (on ? 'Stopping...' : 'Starting...') : does || 'On'));
    n.append(main);
    const change = async (how, call) => {
      const problem = await call(p).catch(e => String(e.message || e));
      if (problem) handleEvent({ kind: 'failed', title: `${name} did not ${how}`, body: problem, ms: 9000 });
    };
    if (main.tagName === 'BUTTON') {
      main.setAttribute('aria-label', `${does} ${name}`);
      main.addEventListener('click', () => on ? window.dash.openStack(p) : change('start', window.dash.startStack));
    }
    if (on && !wait && canStop.has(p)) {
      const stop = el('button', 'node-stop');
      stop.append(el('i'));
      stop.title = `Stop ${name}`;
      stop.setAttribute('aria-label', `Stop ${name}`);
      stop.addEventListener('click', () => change('stop', window.dash.stopStack));
      n.append(stop);
    }
    return n;
  });
  $('stack').replaceChildren(svg('svg', { viewBox: '0 0 438 118', width: 438, height: 118, 'aria-hidden': 'true' }, ...lines), ...nodes);
}

// ---- Tools tab ----

$('shot').addEventListener('click', () => window.dash.screenshot());

// Reminders: written in the Notes box ("20m check the PR", "1h 30m stand up", "90s tea") or set by voice.
let reminders = [];
window.dash.storeGet('reminders').then(r => { reminders = r || []; drawNotes(); });
const saveReminders = () => { window.dash.storeSet('reminders', reminders); drawNotes(); };
function left(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}
function tickTools() {
  const due = reminders.filter(r => r.at <= Date.now());
  if (due.length) {
    reminders = reminders.filter(r => r.at > Date.now());
    for (const r of due) handleEvent({ kind: 'waiting', title: 'Reminder', body: r.text, ms: 10000 });
    saveReminders();
  } else if (!$('tab-notes').hidden) for (const n of document.querySelectorAll('#tab-notes [data-at]')) n.textContent = left(n.dataset.at - Date.now());
}
setInterval(tickTools, 1000);

// Shelf: files dropped on the pill stay listed until removed; drag one out to use it.
let shelf = [];
window.dash.storeGet('shelf').then(s => { shelf = s || []; drawNotes(); });
const saveShelf = () => { window.dash.storeSet('shelf', shelf); drawNotes(); };
pill.addEventListener('dragenter', e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  hovering = true;
  window.dash.setInteractive(true);
  openTab('notes');
});
pill.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
pill.addEventListener('drop', e => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  for (const f of e.dataTransfer.files) {
    const p = window.dash.pathFor(f);
    if (!p) continue;
    if (!shelf.includes(p)) shelf.push(p);
    closeEdit(true);
    openNote = p;
  }
  noteInput.value = ''; // a search would hide the file you just dropped
  saveShelf();
});

// Standup: Dash drafts raw notes from commits, chats, PRs and tasks; you edit; Claude formats them your way.
// One box: it holds the raw notes, and Generate replaces them with the finished standup.
const sNotes = $('standup-notes'), sStatus = $('standup-status');
let sRaw = false; // the box holds notes still to be written, not a finished standup
function showStandup(text, raw = false) {
  sNotes.value = text;
  sRaw = raw;
  render();
}
sNotes.addEventListener('input', () => { sRaw = true; });
$('standup-edit').addEventListener('click', () => {
  const open = $('standup-box').hidden;
  $('standup-box').hidden = !open;
  $('standup-edit').setAttribute('aria-expanded', open);
  $('standup-edit').textContent = open ? 'Close notes' : 'Edit notes';
  render();
  if (open) sNotes.focus();
});
window.dash.standupLast().then(last => { if (last && Date.now() - last.at < 12 * 36e5) { showStandup(last.output); sStatus.textContent = `Written at ${hm(last.at)}`; } });
let standupBusy = false;
async function standupStep(status, work) { // one at a time; a failure is said out loud, also when the panel has closed
  if (standupBusy) return;
  standupBusy = true;
  $('standup-draft').disabled = $('standup-go').disabled = $('standup-now').disabled = true;
  sStatus.textContent = status;
  try { await work(); } catch (err) {
    sStatus.textContent = 'Did not work. Your notes are unchanged';
    handleEvent({ kind: 'failed', title: 'Standup did not work', body: String(err.message || err), sub: 'Your notes are unchanged', ms: 8000 });
  }
  standupBusy = false;
  $('standup-draft').disabled = $('standup-go').disabled = $('standup-now').disabled = false;
}
function replaceStandup(text, raw) { // what was in the box can come back
  const before = sNotes.value, wasRaw = sRaw;
  showStandup(text, raw);
  if (before.trim() && before !== text) offerUndo('Replaced your standup notes', () => showStandup(before, wasRaw));
}
$('standup-draft').addEventListener('click', e => {
  e.stopPropagation();
  standupStep('Collecting...', async () => {
    replaceStandup(await window.dash.standupGather(), true);
    sStatus.textContent = 'Edit the notes, then press Write';
  });
});
$('standup-go').addEventListener('click', () => {
  if (!sNotes.value.trim()) { sStatus.textContent = 'Nothing to write from yet. Press Gather first'; return; }
  standupStep('Claude is writing it...', async () => {
    const r = await window.dash.standupGenerate(sNotes.value);
    if (!r.ok) throw new Error(r.error);
    replaceStandup(r.text);
    sStatus.textContent = 'Ready to copy';
    handleEvent({ kind: 'done', title: 'Standup ready', body: 'Copy it from Day, Standup' });
  });
});
// One press: your own edited notes when the box has some, else freshly gathered ones, then written and copied.
$('standup-now').addEventListener('click', () => standupStep('Collecting...', async () => {
  const notes = sRaw && sNotes.value.trim() ? sNotes.value : await window.dash.standupGather();
  sStatus.textContent = 'Claude is writing it...';
  const r = await window.dash.standupGenerate(notes);
  if (!r.ok) throw new Error(r.error);
  replaceStandup(r.text);
  window.dash.copy(r.text);
  sStatus.textContent = 'Copied. Paste it in Slack';
  handleEvent({ kind: 'done', title: 'Standup copied', body: 'Paste it in Slack' });
}));
$('standup-copy').addEventListener('click', () => {
  if (!sNotes.value.trim()) return;
  window.dash.copy(sNotes.value);
  sStatus.textContent = 'Copied';
});

// ---- Notes: one box writes and finds; everything saved is one list; the open item is a coloured page. ----
// "[] buy milk" or "todo: ..." becomes a to-do, "20m check the PR" a reminder. Connection strings, passwords,
// keys and tokens become secrets: masked everywhere, shown for 10 s on request, copied in full.

const noteInput = $('note-input'), noteList = $('note-list'), noteEdit = $('note-edit');
let clips = [];

const TODO_RE = /^\s*(\[\s?\]|- \[ \]|todo:)\s*/i;
const SECRET_RES = [
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@]+@/i,                         // scheme://user:pass@host
  /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S+/i,
  /\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|chrexec_[A-Za-z0-9]{8,})\b/,
];
const SNIPPET_RE = /^\s*(https?:\/\/|curl |git |npm |npx |node |python |pip |SELECT |UPDATE |db\.|\$ |PS )|[{};]\s*$|`/im;

function classify(text) {
  if (TODO_RE.test(text)) return 'todo';
  if (SECRET_RES.some(re => re.test(text))) return 'secret';
  if (SNIPPET_RE.test(text) || text.includes('\n  ')) return 'snippet';
  return 'note';
}
// Hide the sensitive part, keep enough to recognise it. If no known pattern matches, hide all of it.
function mask(text) {
  const m = text
    .replace(/(:\/\/[^\s:/@]+:)[^\s@]+@/g, '$1••••@')
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)(\s*[:=]\s*)[^\n]+/gi, '$1$2••••')
    .replace(/\b(sk-|AKIA|xox[abpr]-|gh[pousr]_|chrexec_)[A-Za-z0-9_-]{4,}/g, '$1••••');
  return m === text ? '••••' : m;
}

// "20m check the PR" or "1h 30m stand up". A number without a unit is not a time, so "3 eggs" stays a note.
function parseReminder(raw) {
  const m = /^((?:\d+\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])\s*)+)(?<=\s)(\S[\s\S]*)$/i.exec(raw.trim());
  if (!m || classify(raw) === 'secret') return null; // secrets belong in the encrypted store
  let ms = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+)\s*([hms])/gi)) ms += n * { h: 36e5, m: 6e4, s: 1e3 }[u.toLowerCase()];
  return ms > 0 ? { ms, text: m[2] } : null;
}

window.dash.storeGet('clips').then(async c => {
  clips = (c || []).map(n => ({ ...n, type: n.type || classify(n.text) })); // older notes get a type
  const old = await window.dash.storeGet('notes'); // earliest free-text notes become the first saved note
  if (!c && old && old.trim()) { clips = [{ id: Date.now(), text: old.trim(), type: classify(old), at: Date.now() }]; window.dash.storeSet('notes', ''); saveClips(); }
  else drawNotes();
});
function saveClips() { window.dash.storeSet('clips', clips); drawNotes(); }

function addClip(raw) {
  raw = String(raw || '').trim();
  if (!raw) return false;
  const type = classify(raw);
  const text = type === 'todo' ? raw.replace(TODO_RE, '') : raw;
  if (!text) return false;
  clips = clips.filter(c => c.text !== text); // saving the same text again moves it to the top
  clips.unshift({ id: Date.now(), text, type, at: Date.now() });
  saveClips();
  return true;
}

// An item is a saved note, a reminder (has no type) or a shelf file (a path).
const KIND = { todo: 'To-do', snippet: 'Snippet', secret: 'Secret', note: 'Note', reminder: 'Reminder', file: 'File' };
const kindOf = x => typeof x === 'string' ? 'file' : x.type || 'reminder';
const safeText = c => c.type === 'secret' ? mask(c.text) : c.text;
const noteName = x => kindOf(x) === 'file' ? x.split(/[\\/]/).pop() : x.name || safeText(x).split('\n')[0].trim().slice(0, 60);

// Pinned first, then reminders, open to-dos, files, newest notes; finished to-dos sink to the bottom.
const rank = x => ({ reminder: .5, file: 1.5 })[kindOf(x)] ?? (x.pinned ? 0 : 2) + (x.type === 'todo' ? (x.done ? 4 : -1) : 0);
const sortKey = x => kindOf(x) === 'file' ? 0 : kindOf(x) === 'reminder' ? x.at : -x.at;
function listed() {
  const words = noteInput.value.trim().replace(TODO_RE, '').toLowerCase().split(/\s+/);
  const hay = x => `${KIND[kindOf(x)]} ${noteName(x)} ${kindOf(x) === 'file' ? '' : safeText(x)}`.toLowerCase(); // never a secret's hidden part
  return [...clips, ...reminders, ...shelf].filter(x => { const h = hay(x); return words.every(w => h.includes(w)); })
    .sort((a, b) => rank(a) - rank(b) || sortKey(a) - sortKey(b));
}

let openNote = null, editing = null;       // the item on the page, and the one being edited
let shown = null, hideTimer = null;        // the secret you asked to see
function reveal(c) {
  clearTimeout(hideTimer);
  shown = c;
  if (c) hideTimer = setTimeout(() => reveal(null), 10000);
  drawNotes();
}
function selectNote(x) {
  closeEdit(true);
  openNote = x;
  if (shown && shown !== x) reveal(null); else drawNotes();
}

function drawNotes() {
  const list = listed(), hadFocus = noteList.contains(document.activeElement);
  const page = editing || (list.includes(openNote) ? openNote : list[0] ?? null);
  noteList.replaceChildren(...list.map(x => {
    const kind = kindOf(x), b = el('button', `note-row ${kind}${x.done ? ' finished' : ''}`);
    b.append(el('i', 'dot'), el('span', 'grow', noteName(x)));
    if (kind === 'reminder') b.append(countdown(x));
    else if (x.pinned) b.append(useIcon('i-pin', 'sm'));
    b.title = kind === 'file' ? x : safeText(x).slice(0, 300);
    b.setAttribute('aria-label', `${KIND[kind]}: ${noteName(x)}`);
    b.setAttribute('aria-current', String(x === page));
    b.addEventListener('click', () => selectNote(x));
    if (kind === 'file') dragsOut(b, x);
    return b;
  }));
  if (!list.length && noteInput.value.trim()) noteList.append(el('p', 'meta', 'Nothing found'));
  if (hadFocus) noteList.querySelector('[aria-current="true"]')?.focus();
  $('tab-notes').classList.toggle('bare', !page && !noteInput.value.trim());
  drawPage(page);
  render();
}
const countdown = r => { const n = el('span', 'left', left(r.at - Date.now())); n.dataset.at = r.at; return n; };
function dragsOut(n, file) {
  n.draggable = true;
  n.addEventListener('dragstart', e => { e.preventDefault(); window.dash.dragOut(file); });
}

// The page is rebuilt freely; the edit form is fixed in the HTML, so nothing can wipe what you are typing.
function drawPage(x) {
  const kind = x && kindOf(x), view = $('note-view');
  $('note-page').className = kind || 'none';
  noteEdit.hidden = !editing;
  view.hidden = !!editing;
  if (editing) return;
  if (!x) {
    view.replaceChildren(el('p', 'note-text', noteInput.value.trim() ? 'Press Enter to save it.' : 'Nothing saved yet. "20m call Sam" sets a reminder, "[] x" a to-do. Passwords get masked. Drop files here to hold them.'));
    return;
  }
  const act = (text, fn) => { const b = el('button', null, text); b.addEventListener('click', e => { e.stopPropagation(); fn(b); }); return b; };
  const copy = (label, text) => act(label, b => { window.dash.copy(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = label; }, 1200); });
  const icon = (id, label, fn) => { const b = act('', fn); b.append(useIcon(id)); b.classList.add('icon'); b.title = label; b.setAttribute('aria-label', label); return b; };
  const bar = el('div', 'note-acts'), name = noteName(x);
  const parts = [el('div', 'note-kind', kind === 'file' || kind === 'reminder' ? KIND[kind] : `${KIND[kind]}, ${ago(x.at)}`)];

  if (kind === 'reminder') {
    const big = countdown(x);
    big.className = 'note-count';
    parts.push(big, el('p', 'note-text', x.text));
    bar.append(act('Done', () => removeNote(x, `Done: "${name}"`)), act('10 more min', () => { x.at += 6e5; openNote = x; saveReminders(); }));
  } else if (kind === 'file') {
    const drag = el('div', 'note-drag', 'Drag this into any app');
    dragsOut(drag, x);
    parts.push(el('b', 'note-title', name), el('p', 'note-text path', x), drag);
    bar.append(copy('Copy path', x), act('Remove', () => removeNote(x, 'Removed from Shelf. The file itself is safe')));
  } else {
    // The first line is the title, unless you named it, it is long, or it is code.
    const text = shown === x ? x.text : safeText(x), first = text.split('\n')[0];
    const split = !x.name && first.length <= 60 && (kind === 'note' || kind === 'todo');
    if (x.name || split) parts.push(el('b', 'note-title' + (x.done ? ' finished' : ''), x.name || first));
    const rest = split ? text.slice(first.length).trim() : text;
    if (rest) parts.push(el('p', 'note-text' + (kind === 'snippet' || kind === 'secret' ? ' code' : ''), rest));
    if (kind === 'todo') bar.append(act(x.done ? 'Not done' : 'Done', () => { x.done = !x.done; openNote = x; saveClips(); }));
    if (kind === 'secret') bar.append(act(shown === x ? 'Hide' : 'Show', () => { openNote = x; reveal(shown === x ? null : x); }));
    const pin = icon('i-pin', x.pinned ? 'Unpin' : 'Pin to top', () => { x.pinned = !x.pinned; openNote = x; saveClips(); });
    pin.setAttribute('aria-pressed', String(!!x.pinned));
    bar.append(copy('Copy', x.text), act('Edit', () => editNote(x)), pin, icon('i-trash', 'Delete', () => removeNote(x, `Deleted "${name}"`)));
  }
  const was = [...view.querySelectorAll('button')].indexOf(document.activeElement); // keep keyboard focus on the same button
  view.replaceChildren(...parts, bar);
  if (was >= 0) view.querySelectorAll('button')[was]?.focus();
}

// Remove any item. The next one in the list opens, and Undo puts this one back where it was.
function removeNote(x, said) {
  const kind = kindOf(x), at = listed().indexOf(x);
  const from = kind === 'file' ? shelf : kind === 'reminder' ? reminders : clips, index = from.indexOf(x);
  const save = kind === 'file' ? saveShelf : kind === 'reminder' ? saveReminders : saveClips;
  const put = fn => { if (kind === 'file') shelf = fn(shelf); else if (kind === 'reminder') reminders = fn(reminders); else clips = fn(clips); };
  put(a => a.filter(y => y !== x));
  const rest = listed();
  openNote = rest[Math.min(at, rest.length - 1)] ?? null;
  save();
  offerUndo(said, () => { put(a => a.toSpliced(index, 0, x)); openNote = x; save(); });
}

function editNote(c) {
  editing = openNote = c;
  $('edit-name').value = c.name || '';
  $('edit-text').value = c.text;
  $('edit-show').hidden = c.type !== 'secret';
  showEdit(shown === c);
  drawNotes();
  $('edit-text').focus();
}
// A secret stays as dots while you edit it, unless you press Show.
function showEdit(on) {
  $('edit-text').classList.toggle('dots', editing?.type === 'secret' && !on);
  $('edit-show').textContent = on ? 'Hide' : 'Show';
  clearTimeout(hideTimer);
  shown = null;
  if (on) hideTimer = setTimeout(() => showEdit(false), 10000);
}
// Leaving the page keeps your changes; only Cancel and Escape drop them.
function closeEdit(keep) {
  const c = editing;
  if (!c) return;
  const name = $('edit-name').value.trim(), text = $('edit-text').value.trim() || c.text;
  $('edit-name').blur();
  $('edit-text').blur();
  editing = null;
  clearTimeout(hideTimer);
  $('edit-text').value = '';
  if (keep && (name !== (c.name || '') || text !== c.text)) {
    if (name) c.name = name; else delete c.name;
    if (text !== c.text) { c.text = text; if (c.type === 'note' || c.type === 'snippet') { const t = classify(text); c.type = t === 'todo' ? 'note' : t; } } // a note that gains a password gets masked
    if (!clips.includes(c)) clips.unshift(c); // the same text was saved again meanwhile
    saveClips();
  } else drawNotes();
}
noteEdit.addEventListener('submit', e => { e.preventDefault(); closeEdit(true); });
noteEdit.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); closeEdit(false); }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeEdit(true); }
});
$('edit-cancel').addEventListener('click', () => closeEdit(false));
$('edit-show').addEventListener('click', () => showEdit($('edit-text').classList.contains('dots')));

// The box finds while you type, and a small line says what Enter will do.
function noteTyped() {
  const raw = noteInput.value.trim(), r = parseReminder(raw), k = classify(raw);
  $('note-hint').textContent = !raw ? '' : r ? `Enter: remind in ${left(r.ms).replace(/ 0[ms]$/, '')}` : k === 'secret' ? 'Enter: save, masked' : `Enter: save ${KIND[k].toLowerCase()}`;
  drawNotes();
}
noteInput.addEventListener('input', noteTyped);
noteInput.addEventListener('keydown', e => {
  if (e.key === 'Escape') return noteInput.blur();
  if (e.key === 'ArrowDown' && !noteInput.value.includes('\n')) { e.preventDefault(); return noteList.querySelector('button')?.focus(); }
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  const raw = noteInput.value, r = parseReminder(raw);
  if (!raw.trim().replace(TODO_RE, '')) return;
  closeEdit(true);
  noteInput.value = '';
  if (r) { reminders.push(openNote = { id: Date.now(), at: Date.now() + r.ms, text: r.text }); saveReminders(); }
  else { addClip(raw); openNote = clips[0]; }
  noteTyped();
});
noteList.addEventListener('keydown', e => {
  const step = { ArrowDown: 'nextElementSibling', ArrowUp: 'previousElementSibling' }[e.key];
  if (!step) return;
  e.preventDefault();
  const to = document.activeElement[step];
  if (to) to.focus(); else if (e.key === 'ArrowUp') noteInput.focus();
});
$('clip-save').addEventListener('click', async e => {
  e.stopPropagation();
  const text = await window.dash.readClipboard();
  if (!String(text || '').trim().replace(TODO_RE, '')) { $('note-hint').textContent = 'Clipboard is empty'; return; }
  closeEdit(true);
  addClip(text);
  openNote = clips[0];
  noteInput.value = '';
  noteTyped();
});


// ---- Music tab: Apple Music style now playing ----
// Blurred art backdrop, big art that eases smaller when paused, scrubber with elapsed and remaining
// time, filled transport controls. The clock only ticks while this tab is on screen and music plays.

let music = null; // last media state: { title, artist, playing, position, duration, posAt, hasArt }
const fmt = sec => { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
const positionNow = m => !m?.duration ? 0 : Math.min(m.duration, (m.position || 0) + (m.playing ? (Date.now() - (m.posAt || Date.now())) / 1000 : 0));

function drawMusic(m) {
  music = m;
  const am = $('am');
  const src = m?.hasArt ? assets.art : null;
  am.classList.toggle('playing', !!m?.playing);
  am.classList.toggle('has-art', !!src);
  for (const img of [$('am-art'), $('am-backdrop')]) if (src && img.src !== src) img.src = src;
  $('am-title').textContent = m ? m.title : 'Not Playing';
  $('am-artist').textContent = m ? [m.artist, m.album].filter(Boolean).join(' · ') : '';
  $('am-source').textContent = m?.app ? m.app.replace(/\.exe$/i, '').replace(/^.*[!\\]/, '') : '';
  $('am-play').replaceChildren(useIcon(m?.playing ? 'i-pause-f' : 'i-play-f'));
  $('am-scrub').hidden = !m?.duration;
  drawScrub();
}

function drawScrub() {
  if (!music?.duration) return;
  const pos = positionNow(music);
  $('am-fill').style.width = (100 * pos / music.duration) + '%';
  const track = $('am-track');
  track.setAttribute('aria-valuemax', Math.round(music.duration));
  track.setAttribute('aria-valuenow', Math.round(pos));
  track.setAttribute('aria-valuetext', `${fmt(pos)} of ${fmt(music.duration)}`);
  $('am-elapsed').textContent = fmt(pos);
  $('am-left').textContent = '-' + fmt(music.duration - pos);
}

// Ticks only while the panel shows the Music tab and something plays.
setInterval(() => {
  if (pill.classList.contains('panel') && !$('tab-music').hidden && music?.playing) drawScrub();
}, 500);

for (const b of document.querySelectorAll('.am-btn')) {
  b.addEventListener('click', e => { e.stopPropagation(); window.dash.media(b.dataset.cmd); });
}
// Press or drag on the bar: it follows the pointer exactly; the player jumps when you let go. Arrow keys move 5 seconds.
{
  const track = $('am-track');
  const move = sec => { music = { ...music, position: Math.max(0, Math.min(music.duration, sec)), posAt: Date.now() }; drawScrub(); };
  const at = e => { const r = track.getBoundingClientRect(); return (e.clientX - r.left) / r.width * music.duration; };
  let held = null; // where the pointer holds the bar, in seconds
  track.addEventListener('pointerdown', e => {
    if (!music?.duration || e.button !== 0) return;
    track.setPointerCapture(e.pointerId);
    track.classList.add('held');
    move(held = at(e));
  });
  track.addEventListener('pointermove', e => { if (held != null && music?.duration) move(held = at(e)); });
  track.addEventListener('pointerup', () => { if (held != null && music?.duration) { move(held); window.dash.seek(music.position); } });
  track.addEventListener('lostpointercapture', () => { held = null; track.classList.remove('held'); });
  track.addEventListener('click', e => e.stopPropagation());
  track.addEventListener('mousedown', e => e.stopPropagation()); // do not drag the whole pill
  track.addEventListener('keydown', e => {
    const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
    if (!step || !music?.duration) return;
    e.preventDefault();
    move(positionNow(music) + step);
    window.dash.seek(music.position);
  });
}
// The small now-playing card on other tabs opens the Music tab.
$('now').addEventListener('click', e => { if (!e.target.closest('button')) openTab('music'); });

function flash(t, b) {
  queue.unshift({ title: t, body: b, ms: 1500 });
  if (!current?.prompt) next(); // a question from Claude stays until you answer it
}

let lastState = null; // latest state from main, used for the Ask snapshot
let assets = {}, assetsSeen = -1; // album art and app icons, sent separately from state
// Where the pill sits inside the window. At the bottom of the screen the panel cannot grow down, so it keeps one height there.
function setAnchor(x, y) {
  pill.style.setProperty('--ax', x + 'px');
  pill.style.setProperty('--ay', y + 'px');
  document.body.classList.toggle('tall', dockEdge === 'bottom' || (vertical() && y > 130));
}
window.dash.onAnchor(setAnchor);
window.dash.onState(st => { lastState = st; draw(st); });
window.dash.getState().then(st => { lastState = st; draw(st); });
setInterval(() => window.dash.getState().then(draw), 60000); // keeps "5m ago" fresh

// ---- Ask Dash: Ctrl+Alt+A (or the mic tab), speak with Wispr Flow or type, Enter ----

const askInput = $('ask-input'), askState = $('ask-state');

function openAsk() {
  asking = true; // an unsent draft is still there, selected, so typing replaces it
  askState.textContent = '';
  askState.className = '';
  window.dash.setInteractive(true);
  render();
  setTimeout(() => { askInput.focus(); askInput.select(); }, 50);
}
function closeAsk() {
  asking = false;
  askInput.blur();
  if (!hovering) window.dash.setInteractive(false);
  render();
}
window.dash.onAskOpen(openAsk);
window.dash.onPanelOpen(() => { pinned = true; window.dash.setInteractive(true); render(); document.querySelector('.tab.on').focus(); });
function unpin() { if (!pinned) return; pinned = false; if (!hovering) window.dash.setInteractive(false); render(); }
window.addEventListener('blur', unpin);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.target.matches('input, textarea')) return;
  document.activeElement?.blur();
  hovering = false;
  unpin();
  window.dash.setInteractive(false);
  render();
});
$('ask-open').addEventListener('click', e => { e.stopPropagation(); openAsk(); });
$('power').addEventListener('click', e => { e.stopPropagation(); window.dash.quit(); });
askInput.addEventListener('blur', () => { if (asking && !askState.classList.contains('busy')) setTimeout(closeAsk, 150); });

// Wispr Flow pastes the whole sentence at once; a paste with no edits for a moment counts as Enter.
let pasteTimer = null;
askInput.addEventListener('input', e => {
  clearTimeout(pasteTimer);
  if (e.inputType === 'insertFromPaste') pasteTimer = setTimeout(submitAsk, 900);
});
askInput.addEventListener('keydown', e => {
  if (e.key === 'Escape') return closeAsk();
  if (e.key === 'Enter') { clearTimeout(pasteTimer); submitAsk(); }
});

// What Claude may act on: ids, titles, links and times, nothing else.
function snapshot() {
  const st = lastState || {};
  return {
    now: new Date().toString(),
    tasks: tasks.map(t => ({ id: t.id, title: t.title, stage: t.stage })),
    prs: (st.prs || []).map(p => ({ feature: p.title, layer: st.layers?.[p.repo] || p.repo, repo: p.repo, number: p.number || null, status: p.status, url: p.url })),
    chats: (st.sessions || []).map(s => ({ title: s.title || s.topic || s.folder, state: s.state, step: s.progress ? `${s.progress.step}/${s.progress.total} ${s.progress.text}` : null })),
    meetings: (st.meetings || []).map(m => ({ title: m.title, start: dayTime(m.start) })),
    reminders: reminders.map(r => ({ text: r.text, in_minutes: Math.round((r.at - Date.now()) / 60000) })),
    now_playing: st.media ? `${st.media.title} by ${st.media.artist}` : null,
  };
}

// Commands that need no thinking run instantly, without Claude. Spoken commands use the same list.
const act = (say, ...actions) => () => ({ say, actions });
const QUICK = [
  [/^(?:search|google|search google)(?: for)? (.+)$/i, m => ({ say: 'Searching ' + m[1], actions: [{ type: 'open', url: 'https://www.google.com/search?q=' + encodeURIComponent(m[1]) }] })],
  [/^(?:search youtube for|play) (.+) on youtube$|^search youtube for (.+)$/i, m => ({ say: 'Searching YouTube', actions: [{ type: 'open', url: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(m[1] || m[2]) }] })],
  [/^(?:turn (?:the )?volume up|increase (?:the )?volume|louder)$/i, act('Volume up', { type: 'volume', how: 'up' })],
  [/^(?:turn (?:the )?volume down|(?:decrease|reduce|lower) (?:the )?volume|quieter)$/i, act('Volume down', { type: 'volume', how: 'down' })],
  [/^volume up\.?$/i, act('Volume up', { type: 'volume', how: 'up' })],
  [/^volume down\.?$/i, act('Volume down', { type: 'volume', how: 'down' })],
  [/^(un)?mute\.?$/i, act('Sound toggled', { type: 'volume', how: 'mute' })],
  [/^(take a )?screenshot\.?$/i, act('Select an area', { type: 'screenshot' })],
  [/^hide from screen share\.?$/i, act('Hidden from screen share', { type: 'share', hide: true })],
  [/^show in screen share\.?$/i, act('Visible in screen share', { type: 'share', hide: false })],
  [/^(write|do) my standup\.?$/i, act('', { type: 'standup' })],
  [/^(pause|play|resume)( (the )?(music|song))?\.?$/i, () => ({ say: 'Done', actions: [{ type: 'media', cmd: 'play_pause' }] })],
  [/^(next|skip)( (song|track))?\.?$/i, () => ({ say: 'Next track', actions: [{ type: 'media', cmd: 'next' }] })],
  [/^(previous|last|back)( (song|track))?\.?$/i, () => ({ say: 'Previous track', actions: [{ type: 'media', cmd: 'previous' }] })],
  [/^remind me in (\d+) ?(min(ute)?s?|m|hours?|h) (to |about )?(.+?)\.?$/i,
    m => ({ say: `Reminder in ${m[1]} ${/^h/i.test(m[2]) ? 'h' : 'min'}`, actions: [{ type: 'reminder', minutes: +m[1] * (/^h/i.test(m[2]) ? 60 : 1), text: m[5] }] })],
  [/^(record|start recording|grain)\.?$/i, () => ({ say: 'Opening Grain', actions: [{ type: 'grain' }] })],
];

// "open slack", "launch the calculator": null when it is not that, or no such app exists.
async function openPlan(text) {
  const m = /^(?:open|launch|start|pull up)(?: up)? (.+?)[.!]?$/i.exec(text);
  const name = m && await window.dash.openApp(m[1]);
  return name ? { say: 'Opening ' + name, actions: [], opened: name } : null;
}
// Steps the voice process carries out in the app in front (helper/hands.py). Each is checked there.
const STEPS = [
  [/^(?:go to |open )?(?:the )?(?:d\.?m\.?s?|slack|messages?)?[\s,.]*(?:and )?(?:search|look|find)(?: up)?(?: for)?(?: an?| the)? (?:person|guy|user|someone|contact|channel|dm)(?: called| named| of| for)? (.+)$/i, m => 'goto ' + m[1]],
  [/^(?:go to |open )(?:the |a )?(?:d\.?m\.?|chat|messages?)(?: of| with| for| to)? (.+)$/i, m => 'goto ' + m[1]],
  [/^(?:go to|open|message|text|find|switch to|chat with)(?: the)? (.+?)(?:'s|’s)? (?:d\.?m\.?s?|dms?|chat|direct messages?|channel|conversation)$/i, m => 'goto ' + m[1]],
  [/^([\w ]+?)(?:'s|’s) (?:d\.?m\.?|chat)$/i, m => 'goto ' + m[1]],
  [/^(?:message|text|chat with|dm|ping) (.+)$/i, m => 'goto ' + m[1]],
  [/^(?:start|begin) (?:typing|dictat\w+)$/i, () => 'typing on'],
  [/^(?:stop|end|finish) (?:typing|dictat\w+)$/i, () => 'typing off'],
  [/^(?:type|write) (.+)$/i, m => 'say ' + m[1]],
  [/^(?:click|press|tap|select|hit)(?: on)?(?: the)? (enter|return|send)(?: button| key)?$|^send(?: it| that| now| the message| this message)?$/i, () => 'send'],
  [/^(?:press|hit) (tab|escape|space|backspace|up|down|left|right)$/i, m => 'press ' + m[1].toLowerCase()],
  [/^(?:new|next) line$/i, () => 'press shift+enter'],
  [/^scroll (up|down)$/i, m => 'press page' + m[1].toLowerCase()],
  [/^(?:scratch|delete|remove) that$/i, () => 'scratch'],
  [/^undo$/i, () => 'press ctrl+z'], [/^redo$/i, () => 'press ctrl+y'], [/^copy(?: that| it)?$/i, () => 'press ctrl+c'],
  [/^paste(?: that| it)?$/i, () => 'press ctrl+v'], [/^select all$/i, () => 'press ctrl+a'], [/^go back$/i, () => 'press alt+left'],
  [/^go forward$/i, () => 'press alt+right'], [/^next tab$/i, () => 'press ctrl+tab'], [/^previous tab$/i, () => 'press ctrl+shift+tab'],
  [/^new tab$/i, () => 'press ctrl+t'], [/^(?:switch|next) window$/i, () => 'press alt+tab'],
  [/^(?:click|tap|select)(?: on)?(?: the)? (.+?)(?: button| link| tab)?$/i, m => 'click ' + m[1]],
];
const stepPlan = text => STEPS.map(([re, fn]) => { const m = re.exec(text); return m && { say: '', actions: [{ type: 'do', step: fn(m).replace(/^(goto .+?)(?:'s|’s)$/, '$1') }] }; }).find(Boolean);

// "Can you open Slack for me, please?" means "open Slack".
const bare = t => t.trim().replace(/^(?:(?:please|can you|could you|will you|i want to|i want you to|just|now|and|so|okay|ok)[, ]+)+/i, '')
  .replace(/(?:[, ]+(?:please|for me|now|thanks|thank you))+[.!?]*$/i, '').replace(/[.!?,]+$/, '');
// One command. Opening happens right here; everything else comes back as actions.
async function singlePlan(text) {
  const quick = QUICK.map(([re, fn]) => { const m = re.exec(text); return m && fn(m); }).find(Boolean) || stepPlan(text);
  if (quick) return quick;
  const go = /^go to (?:the )?(.+)$/i.exec(text); // an app or site if there is one, else a person or channel
  return await openPlan(go ? 'open ' + go[1] : text) || (go && { say: '', actions: [{ type: 'do', step: 'goto ' + go[1] }] });
}
// "Open Slack, go to Sam's DM and start typing hi, are you free?": in order, waiting for each app to be in front.
// Everything after "start typing" is your message, so it is never split.
async function quickPlan(said) {
  window.dash.voiceDo('begin');
  const text = bare(said);
  const cut = /^(.*?)\b(start|begin) (?:typing|dictating|dictation)\b[\s,.:]*(.*)$/is.exec(text);
  const one = !cut && await singlePlan(text);
  if (one) return one;
  const parts = (cut ? cut[1] : text).split(/[,.;]\s+(?:and |then )*|\s+(?:and then|and|then)\s+/i).map(bare).filter(Boolean);
  if (!cut && parts.length < 2) return null;
  const said1 = [], actions = [];
  let opened = null; // the app the next step belongs to
  for (const [i, part] of parts.entries()) {
    let plan = await singlePlan(part);
    if (!plan && i && /^(open|launch|start) /i.test(parts[0])) plan = await openPlan('open ' + part); // "open Slack and Chrome"
    if (!plan) {
      if (!i) return null; // nothing done yet: let the better model listen
      return { say: `I did not get "${part}"`, actions };
    }
    if (plan.say) said1.push(plan.say);
    if (plan.actions[0]?.step?.startsWith('goto')) opened = null; // the link opens Slack by itself
    if (opened && plan.actions.some(a => a.type === 'do')) { actions.push({ type: 'do', step: 'wait ' + opened }); opened = null; }
    actions.push(...plan.actions);
    opened = plan.opened || opened;
  }
  if (cut) {
    if (opened) actions.push({ type: 'do', step: 'wait ' + opened });
    actions.push({ type: 'do', step: 'typing on' });
    if (cut[3]) actions.push({ type: 'do', step: 'say ' + cut[3] });
  }
  return { say: said1.join(', '), actions };
}

async function submitAsk() {
  const text = askInput.value.trim().replace(/^(?:(?:hey|ok|okay) dash|(?:hey )?jarvis)[,.]? /i, '');
  if (!text || askState.classList.contains('busy')) return;
  try {
    const quick = await quickPlan(text);
    askState.textContent = quick ? '' : 'Thinking';
    askState.className = quick ? '' : 'busy';
    const plan = quick || await window.dash.ask(text, snapshot());
    if (plan.failed) throw new Error(plan.say);
    askState.className = '';
    const said = await runActions(plan.actions);
    askInput.value = '';
    closeAsk();
    const did = plan.actions?.length || plan.opened;
    handleEvent({ kind: 'info', title: 'Dash', body: said || plan.say || (did ? 'Done' : 'I found nothing to do for that'), ms: 7000 });
  } catch (err) { // keep the text, so you can try again
    askState.textContent = '';
    askState.className = '';
    closeAsk();
    handleEvent({ kind: 'failed', title: 'That did not work', body: String(err.message || err), sub: 'Ctrl+Alt+A brings your text back', ms: 9000 });
  }
}

const STAGE_KEYS = new Set(STAGES.map(([k]) => k));
async function runActions(actions) {
  let say = null;
  for (const a of actions || []) {
    if (a.type === 'add_task' && a.title) {
      tasks.push({ id: Date.now() + Math.random(), title: String(a.title), stage: STAGE_KEYS.has(a.stage) ? a.stage : pickStage(a.title), added: Date.now() });
      saveTasks();
    } else if (a.type === 'move_task') {
      const t = tasks.find(x => x.id === a.task_id);
      if (t && STAGE_KEYS.has(a.stage)) moveTo(t, a.stage);
    } else if (a.type === 'reminder' && a.minutes > 0 && a.text) {
      reminders.push({ id: Date.now(), at: Date.now() + a.minutes * 60000, text: String(a.text) });
      saveReminders();
    } else if (a.type === 'media' && ['play_pause', 'next', 'previous'].includes(a.cmd)) {
      window.dash.media(a.cmd);
    } else if (a.type === 'open_app' && a.name) {
      const opened = await window.dash.openApp(a.name);
      if (!opened) say = `No app called ${a.name}`;
    } else if (a.type === 'do') {
      window.dash.voiceDo(a.step);
    } else if (a.type === 'volume') {
      window.dash.volume(a.how);
    } else if (a.type === 'screenshot') {
      window.dash.screenshot();
    } else if (a.type === 'share') {
      window.dash.shareHide(!!a.hide);
    } else if (a.type === 'grain') {
      window.dash.grain();
    } else if (a.type === 'note' && a.text) {
      addClip(a.text);
    } else if (a.type === 'copy' && a.text) {
      window.dash.copy(String(a.text));
    } else if (a.type === 'open' && /^https:\/\//.test(a.url || '')) {
      window.dash.open(a.url);
    } else if (a.type === 'standup') {
      askState.textContent = 'Writing standup';
      askState.className = 'busy';
      const r = await window.dash.standupGenerate(await window.dash.standupGather());
      askState.className = '';
      if (r.ok) { showStandup(r.text); window.dash.copy(r.text); say = 'Standup copied. Paste it in Slack.'; }
      else say = r.error;
    }
  }
  return say;
}

// Hide from screen share toggle: on by default, the choice is kept in settings.json.
(async () => {
  const b = $('share-hide');
  const show = on => { b.lastElementChild.textContent = on ? 'Hidden from screen share' : 'Visible in screen share'; b.classList.toggle('on', on); b.title = (on ? 'Click to show Dash in screen share' : 'Click to hide Dash from screen share') + ' (Ctrl+Alt+H)'; b.setAttribute('aria-pressed', on); };
  let on = (await window.dash.storeGet('settings'))?.hideShare !== false;
  show(on);
  b.addEventListener('click', e => { e.stopPropagation(); on = !on; show(on); window.dash.shareHide(on); });
  window.dash.onShareHide(v => { on = v; show(v); }); // Ctrl+Alt+H
})();

// Ask Claude. Kept in memory only, so it is gone when Dash restarts.
(() => {
  let turns = [], busy = false, round = 0; // round: goes up when the chat is cleared
  const log = $('chat-log'), input = $('chat-input'), send = $('chat-send');
  const burst = () => { const s = svg('svg', { class: 'burst', 'aria-hidden': 'true' }); s.append(svg('use', { href: '#i-burst' })); return s; };
  // ``` blocks and `names` get a code look; everything else stays plain text.
  const pretty = text => text.split(/```[\w-]*\n?([\s\S]*?)```\n?/).flatMap((part, i) => i % 2
    ? [el('pre', null, part.replace(/\n$/, ''))]
    : part.split(/`([^`\n]+)`/).map((t, k) => k % 2 ? el('code', null, t) : document.createTextNode(t)));
  // Model and effort: remembered, and used from the next question on.
  const pick = { model: 'sonnet', effort: 'medium' };
  for (const what of ['model', 'effort']) {
    const all = [...document.querySelectorAll(`#pick-menu [data-${what}]`)], kept = localStorage.getItem('chat-' + what);
    const set = v => {
      pick[what] = v;
      for (const b of all) b.setAttribute('aria-checked', b.dataset[what] === v);
      const label = all.find(b => b.dataset[what] === v).textContent;
      $('pick-open').querySelector(what === 'model' ? 'b' : 'span').textContent = label;
      if (what === 'effort') $('effort-now').textContent = label;
    };
    set(all.some(b => b.dataset[what] === kept) ? kept : pick[what]);
    for (const b of all) b.addEventListener('click', () => { set(b.dataset[what]); localStorage.setItem('chat-' + what, b.dataset[what]); $('pick-menu').hidePopover(); input.focus(); });
  }
  // Escape closes the menu, not the whole panel. Up and down move through it.
  $('chat-pick').addEventListener('keydown', e => {
    const menu = e.target.closest('.pmenu') || $('pick-menu');
    if (!$('pick-menu').matches(':popover-open')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu.hidePopover(); }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const rows = [...menu.querySelectorAll(':scope > button')], at = rows.indexOf(e.target);
    rows[at < 0 ? 0 : (at + step + rows.length) % rows.length].focus();
  });
  const ready = () => { send.disabled = busy || !input.value.trim(); };
  const add = (role, text) => {
    const li = el('li', 'chat-' + role);
    if (role === 'user') li.textContent = text; else li.append(burst(), text);
    log.append(li);
    $('chat-clear').hidden = false;
    log.scrollTop = log.scrollHeight;
    return li;
  };
  const ask = async () => {
    const text = input.value.trim();
    if (busy || !text) return;
    input.value = '';
    const mine = round, asked = { role: 'user', text };
    turns.push(asked);
    const bubble = add('user', text), wait = add('bot', 'Thinking...');
    wait.classList.add('wait');
    busy = true;
    ready();
    const r = await window.dash.chat(turns, pick).catch(err => ({ ok: false, error: String(err.message || err) }));
    busy = false;
    if (mine !== round) return ready(); // cleared meanwhile
    if (r.ok) {
      turns.push({ role: 'bot', text: r.text });
      const copy = el('button', 'chat-copy', 'Copy');
      copy.addEventListener('click', () => { window.dash.copy(r.text); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1200); });
      wait.classList.remove('wait');
      wait.replaceChildren(burst(), ...pretty(r.text), copy);
      log.scrollTop = Math.max(0, bubble.offsetTop - log.offsetTop - 10); // a long answer is read from its start
    } else { // nothing was lost: the question goes back in the box
      turns = turns.filter(t => t !== asked);
      bubble.remove();
      wait.remove();
      $('chat-clear').hidden = !log.children.length;
      if (!input.value) input.value = text;
      fieldError($('chat-box'), `Claude did not answer (${r.error}). Your question is back in the box.`);
    }
    ready();
  };
  input.addEventListener('input', ready);
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') return input.blur();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); }
  });
  send.addEventListener('click', ask);
  // An idea only fills the box, so you see what goes to Claude before you send it.
  for (const b of $('chat-ideas').children) b.addEventListener('click', async () => {
    const copied = String(await window.dash.readClipboard() || '').trim();
    if (!copied) return fieldError($('chat-box'), 'Nothing copied yet. Copy some text first.');
    input.value = `${b.dataset.start}\n\n${copied}`.slice(0, 8000);
    input.focus();
    input.scrollTop = 0;
    ready();
  });
  $('chat-clear').addEventListener('click', e => { e.stopPropagation();
    const oldTurns = turns, old = [...log.children].filter(li => !li.classList.contains('wait'));
    round++; turns = []; log.replaceChildren(); $('chat-clear').hidden = true; input.focus();
    offerUndo('Chat cleared', () => { turns = [...oldTurns.filter((t, i) => t.role === 'bot' || oldTurns[i + 1]), ...turns]; log.prepend(...old); $('chat-clear').hidden = false; });
  });
  ready();
})();

// ---- Voice: Ctrl+Alt+J, or "Hey Dash" when switched on ----
// helper/voice.py sends: starting, listening, level (0 to 100), thinking, heard (a command), typed (dictation), timeout, silent.
// A command Dash does not know is never passed to Claude, so voice costs no tokens.
{
  const bars = Array.from({ length: 41 }, () => el('i'));
  $('voice-bars').append(...bars);
  let heights = []; // newest first: sound starts in the middle and moves out to both sides
  const level = n => {
    heights = n ? [Math.min(1, n / 50), ...heights].slice(0, 21) : [];
    bars.forEach((b, i) => { b.style.scale = `1 ${Math.max(.09, heights[Math.abs(i - 20)] || 0)}`; });
    pill.style.setProperty('--loud', heights[0] || 0);
  };
  let last = null; // the last command: what was heard, what came of it
  const words = (text, more) => {
    $('voice-main').textContent = text;
    $('voice-sub').textContent = more;
    $('voice-main').classList.toggle('long', text.length > 44);
  };
  // Nothing going on: the tab keeps the last command, or an example to try.
  const rest = () => {
    pill.dataset.voice = '';
    $('voice-picks').replaceChildren();
    $('ask').classList.remove('stacked');
    level(0);
    if (last) words(last[0], last[1] === 'Working on it' ? '' : last[1]);
    else words('Try "Open Slack"', handsOn ? 'Just say it. "Stop listening" ends it' : on ? 'Say "Hey Dash" first, or press Speak command' : 'Press Speak command, then say it');
  };
  let closing = null, handsOn = false, typingNow = false, on = false; // on: "Hey Dash"
  const show = (text, on, more = '', picks = []) => { // on: still taking a command; more: the small second line
    clearTimeout(closing);
    listening = true;
    pill.dataset.voice = on ? 'listening' : /^(Working|One moment|Listening closer)/.test(text) ? 'thinking' : 'said';
    words(text, more);
    $('voice-picks').replaceChildren(...picks.map((name, i) => {
      const b = el('button', 'pick');
      b.append(el('span', null, name));
      b.title = name;
      b.prepend(el('b', null, String(i + 1)));
      b.addEventListener('click', e => { e.stopPropagation(); window.dash.voicePick(i + 1); show('Opening ' + name, false); closing = setTimeout(hide, 15000); });
      return b;
    }));
    const long = picks.join('').length > 30; // long names get a line each, so none is cut off
    $('ask').classList.toggle('stacked', long);
    pill.style.setProperty('--picks', picks.length);
    level(0);
    render();
  };
  const hide = () => {
    clearTimeout(closing);
    listening = false;
    rest();
    render();
  };
  window.dash.onVoice(async ev => {
    if (ev.type === 'level') return level(ev.n);
    if (ev.type === 'session') {
      handsOn = ev.text === 'on';
      typingNow = false;
      drawHands();
      show(handsOn ? 'Hands-free is on' : 'Hands-free is off', false, handsOn ? 'Say "stop listening" to end' : '');
      closing = setTimeout(hide, 2500);
      return;
    }
    if (ev.type === 'mode') {
      typingNow = ev.text === 'typing';
      drawHands();
      show(typingNow ? 'Typing what you say' : 'Listening for commands', false, typingNow ? '"send it", "scratch that" or "stop typing"' : 'Typing has stopped');
      closing = setTimeout(hide, 2500);
      return;
    }
    if (ev.type === 'ask') {
      const picks = [...ev.text.matchAll(/\d ([^,]+)/g)].map(m => m[1]);
      if (ev.text.startsWith('Which one?')) show('Which one?', true, 'Say the number, or click', picks);
      else { const [a, b] = ev.text.split(/(?<=[.?]) /); show(a.replace(/\.$/, ''), true, b || ''); } closing = setTimeout(hide, 15000); return; }
    if (ev.type === 'note') { if (last) last[1] = ev.text; show(ev.text, false); closing = setTimeout(hide, 3000); return; }
    if (ev.type === 'starting') { if (!asking) show('One moment', false, 'Starting the microphone'); return; }
    if (ev.type === 'listening') { if (!asking) show('Listening', true, 'Try "open Slack"'); return; }
    if (ev.type === 'thinking') { if (listening) show('Working it out', false); return; }
    if (ev.type === 'moved') { show('You switched windows', false, 'Your text is copied. Press Ctrl+V'); closing = setTimeout(hide, 4000); return; }
    if (ev.type === 'typed') { if (listening) hide(); return; }
    if (ev.type === 'silent' && ev.text === 'wake')
      return handleEvent({ kind: 'info', title: '"Hey Dash" cannot hear you', body: 'No microphone gives any sound', sub: 'Is it muted? Dash keeps trying', ms: 9000 });
    if (ev.type === 'silent') {
      if (listening) { show('I hear nothing', false, 'Is your microphone muted?'); closing = setTimeout(hide, 4000); }
      return;
    }
    if (ev.type === 'timeout') { if (listening) { show("Didn't catch that", false); closing = setTimeout(hide, 1600); } return; }
    if (ev.type === 'error') { if (listening) hide(); return handleEvent({ kind: 'info', title: 'Voice', body: ev.text, ms: 6000 }); }
    if (ev.type !== 'heard' || asking) return;
    if (/^ask claude\W*$/i.test(ev.text)) { hide(); window.dash.focusAsk(); return; }
    const heard = ev.text[0].toUpperCase() + ev.text.slice(1);
    if (!handsOn) show(heard, false);
    const known = await quickPlan(ev.text);
    if (!known && ev.n === 1) { if (!handsOn) show('Listening closer', false); return window.dash.voiceRetry(); } // the better, slower model tries
    const plan = known || { say: 'I don\'t know that one', more: `I heard "${ev.text}"`, actions: [], unknown: true };
    if (handsOn && plan.unknown && !/^\W*(open|go to|click|start|type|send|search|play|press|scroll|message)\b/i.test(ev.text)) return; // talk that is not for Dash
    last = [heard, plan.say || 'Working on it'];
    show(...(plan.unknown ? [plan.say, false, plan.more] : [heard, false, last[1]]));
    const mine = last, said = await runActions(plan.actions);
    if (said) { mine[1] = said; show(heard, false, said); }
    // Opening a chat can take a few seconds: the bubble stays until the result (a note) replaces it.
    const slow = plan.actions.some(a => a.step?.startsWith('goto') || a.step?.startsWith('wait'));
    closing = setTimeout(hide, slow ? 15000 : plan.unknown ? 4000 : 1500);
  });

  function drawHands() {
    const b = $('voice-hands');
    b.setAttribute('aria-checked', handsOn);
    $('tab-voice').classList.toggle('hands-on', handsOn);
    if (!listening) rest();
    $('hands-dot').hidden = !handsOn;
    $('hands-dot').className = 'dot hands' + (typingNow ? ' typing' : '');
    render();
  }
  $('voice-hands').addEventListener('click', e => { e.stopPropagation(); window.dash.voiceSession('toggle'); });
  $('voice-talk').addEventListener('click', e => { e.stopPropagation(); if (pill.dataset.voice === 'listening') { window.dash.voiceStop(); hide(); } else window.dash.voiceListen(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && listening) { window.dash.voiceStop(); hide(); } }, true);
  const wakeBtn = $('voice-wake');
  const draw = () => {
    wakeBtn.setAttribute('aria-checked', on);
    if (!listening) rest();
  };
  drawHands();
  draw();
  window.dash.storeGet('settings').then(s => { on = s?.voiceWake === true; draw(); });
  wakeBtn.addEventListener('click', e => { e.stopPropagation(); on = !on; draw(); window.dash.voiceWake(on); });
}
