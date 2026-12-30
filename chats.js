// Reads Claude's own chat files (~/.claude/projects/*/*.jsonl) for three things Dash shows:
// PR links you pushed, earlier chats, and how much Claude wrote per hour. Nothing leaves this machine.
const fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(os.homedir(), '.claude', 'projects');
const HOUR = 36e5;

// Newest first. Only chats of the last `days` days.
function files(days, root = ROOT) {
  const since = Date.now() - days * 24 * HOUR, out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()); } catch {}
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, d.name)).filter(f => f.endsWith('.jsonl')); } catch {}
    for (const f of names) try {
      const file = path.join(root, d.name, f), st = fs.statSync(file);
      if (st.mtimeMs >= since) out.push({ file, id: f.slice(0, -6), at: st.mtimeMs, size: st.size });
    } catch {}
  }
  return out.sort((a, b) => b.at - a.at);
}

// Calls fn with each whole line that holds one of the needles, and jumps over everything else: chat files
// can be hundreds of MB. Returns where the last whole line ended, so the next read can start there.
async function eachLine(file, start, needles, fn) {
  const fh = await fs.promises.open(file, 'r');
  let carry = Buffer.alloc(0), at = start;
  try {
    for (;;) {
      const chunk = Buffer.allocUnsafe(1 << 22), { bytesRead } = await fh.read(chunk, 0, chunk.length, at + carry.length);
      if (!bytesRead) return at;
      const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
      const end = buf.lastIndexOf(10) + 1, lines = new Set();
      for (const n of needles) for (let i = buf.indexOf(n); i >= 0 && i < end;) {
        lines.add(buf.lastIndexOf(10, i) + 1);
        i = buf.indexOf(n, buf.indexOf(10, i) + 1);
      }
      for (const from of [...lines].sort((x, y) => x - y)) fn(buf.toString('utf8', from, buf.indexOf(10, from)));
      carry = Buffer.from(buf.subarray(end));
      at += end;
    }
  } finally { await fh.close(); }
}

// Titles sit near the end of the file, so the tail is enough. Chats without a title (Dash's own calls) are skipped.
async function earlier(days, max, skip = new Set(), root = ROOT) {
  const out = [];
  for (const f of files(days, root)) {
    if (out.length >= max) break;
    if (skip.has(f.id)) continue;
    let title = '';
    try {
      await eachLine(f.file, Math.max(0, f.size - 256 * 1024), ['"customTitle"'], l => {
        try { title = JSON.parse(l).customTitle || title; } catch {}
      });
    } catch {}
    if (title) out.push({ id: f.id, title, at: f.at });
  }
  return out;
}

// Tokens Claude wrote in each of the last `hours` clock hours, oldest first. Later calls read only what was added.
const seen = new Map(); // file: bytes already read
const perMessage = new Map(); // a message is written once per block with the same id; count it once
async function hourly(hours, root = ROOT) {
  const first = Math.floor(Date.now() / HOUR) - hours + 1;
  for (const f of files(hours / 24 + .1, root)) {
    const from = seen.get(f.file) || 0;
    if (f.size <= from) continue;
    try {
      // The id and the count are picked out by pattern: parsing every reply in full took 15 s on a busy day.
      seen.set(f.file, await eachLine(f.file, from, ['"output_tokens"'], l => {
        const n = /"output_tokens":(\d+)/.exec(l), id = /"id":"(msg_[^"]+)"/.exec(l), t = l.match(/"timestamp":"[^"]+"/g)?.at(-1);
        const h = t && Math.floor(Date.parse(t.slice(13, -1)) / HOUR);
        if (n && id && h >= first && l.includes('"type":"assistant"')) perMessage.set(id[1], [h, +n[1]]);
      }));
    } catch {}
  }
  const sums = Array(hours).fill(0);
  for (const [id, [h, n]] of perMessage) if (h < first) perMessage.delete(id); else sums[h - first] += n;
  return sums;
}

// Yours, not the ones you only read or reviewed: the chat must have pushed a branch to that same repo.
const strings = v => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
async function findPrs(days, PR, CREATE, root = ROOT) {
  const out = [];
  for (const f of files(days, root)) {
    let title = '';
    const pushes = new Map(), links = new Map();
    const key = m => `${m[1]}/${m[2]}/${m[3]}`.toLowerCase();
    try {
      await eachLine(f.file, 0, ['/pull', '"customTitle"'], l => {
        const link = l.includes('/pull');
        let e; try { e = JSON.parse(l); } catch { return; }
        if (e.customTitle) title = e.customTitle;
        if (!link) return;
        const at = Date.parse(e.timestamp) || f.at;
        for (const c of Array.isArray(e.message?.content) ? e.message.content : [{ type: 'text', text: e.message?.content }]) {
          if (c.type === 'tool_result') for (const t of strings(c.content)) {
            if (/remote:/.test(t)) for (const m of t.matchAll(CREATE)) pushes.set(m[0], { url: m[0], key: key(m), repo: m[3], branch: decodeURIComponent(m[4]), at });
          }
          if (c.type === 'text') for (const m of String(c.text || '').matchAll(PR)) if (!links.has(m[0])) links.set(m[0], { url: m[0], key: key(m), repo: m[3], number: +m[4], at });
        }
      });
    } catch {}
    const mine = new Set([...pushes.values()].map(p => p.key));
    for (const p of [...pushes.values(), ...[...links.values()].filter(p => mine.has(p.key))]) out.push({ ...p, session: f.id, title: title || 'Untitled chat' });
  }
  return out;
}

module.exports = { files, earlier, hourly, findPrs };
