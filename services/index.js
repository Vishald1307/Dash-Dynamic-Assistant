// Start and stop for the stack map; private/config.js names the services. Each app runs from its main folder with its local settings, and
// local-only.js / local_only.py refuse every connection that leaves this laptop: no AWS, no live
// database, no model calls. Output goes to _local/logs/dash-<port>.log.
const fs = require('fs'), path = require('path'), net = require('net'), { spawn, execFile } = require('child_process');
const { stopDb } = require('./databases');
const slash = p => p.replace(/\\/g, '/');

module.exports = ({ base, pidFile, apps }) => {
  const local = path.join(base, '_local'), logs = path.join(local, 'logs');
  const guard = ['-r', path.join(__dirname, 'local-only.js')];
  const node = (dir, args, env) => ({ dir, exe: 'node', args: [...guard, ...args], env });
  const SERVICES = apps ? apps({ base, local, here: __dirname, node, slash }) : {};
  // Which process Dash started for each port. Kept in a file, because services outlive Dash.
  let pids = {};
  try { pids = JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch {}
  const remember = (port, pid) => { if (pid) pids[port] = pid; else delete pids[port]; fs.writeFileSync(pidFile, JSON.stringify(pids)); };

  // "localhost" can mean 127.0.0.1 or ::1; Angular listens on only one of them.
  const tryHost = (port, host) => new Promise(res => {
    const s = net.connect({ port, host }), done = up => { s.destroy(); res(up); };
    s.setTimeout(600, () => done(false)).on('connect', () => done(true)).on('error', () => done(false));
  });
  const isUp = async port => (await Promise.all([tryHost(port, '127.0.0.1'), tryHost(port, '::1')])).some(Boolean);
  const until = async (test, seconds) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise(r => setTimeout(r, 500))) if (await test()) return true;
    return false;
  };

  // Both give null when it worked, else the reason in plain words.
  async function start(port, onBusy = () => {}) {
    const s = SERVICES[port];
    if (!s) return 'Dash does not know this service';
    if (await isUp(port)) return null;
    for (const need of s.needs || []) if (!await isUp(need)) {
      onBusy(need, true);
      const problem = await start(need).finally(() => onBusy(need, false));
      if (problem) return `${need === 27017 ? 'MongoDB' : 'MySQL'} did not start`;
    }
    fs.mkdirSync(logs, { recursive: true });
    const logFile = path.join(logs, `dash-${port}.log`), out = fs.openSync(logFile, 'w');
    const [exe, args, cwd] = s.db
      ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'), [slash(path.join(local, s.db))], local]
      : [s.exe, s.args, path.join(base, s.dir)];
    // detached: it keeps running when Dash closes
    const child = spawn(exe, args, { cwd, env: { ...process.env, ...s.env }, windowsHide: true, detached: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    let ended = null;
    child.on('error', e => { ended = e.message; }).on('exit', code => { if (!s.db || code) ended = `It stopped with code ${code}`; });
    child.unref();
    if (!s.db && child.pid) remember(port, child.pid);
    await until(async () => ended || await isUp(port), 180);
    if (await isUp(port) && !ended) return null;
    if (!s.db) { if (!ended && child.pid) await kill(child.pid); remember(port, null); }
    return `${ended || 'No answer after 3 minutes'}. See _local/logs/dash-${port}.log`;
  }

  const run = (file, args) => new Promise(res => execFile(file, args, { windowsHide: true, timeout: 20000 }, (err, o) => res(err ? null : String(o).trim())));
  const kill = pid => run('taskkill', ['/PID', String(pid), '/T', '/F']);
  // The listener has to be the process Dash started, or a child of it. Windows reuses process numbers,
  // and something else (a tunnel, your own terminal) may hold the port by now.
  const isOurs = async port => pids[port] && await run('powershell.exe', ['-NoProfile', '-Command',
    `$all=@{}; Get-CimInstance Win32_Process | % { $all[[int]$_.ProcessId]=[int]$_.ParentProcessId }; Get-NetTCPConnection -State Listen -LocalPort ${+port} -EA 0 | Select -Expand OwningProcess -Unique | % { $p=[int]$_; while ($p -and $p -ne ${+pids[port]} -and $all.ContainsKey($p)) { $q=$all[$p]; if ($q -eq $p) { break }; $p=$q }; if ($p -eq ${+pids[port]}) { 'yes' } }`]) === 'yes';

  async function stop(port) {
    const s = SERVICES[port];
    if (!s) return 'Dash does not know this service';
    if (s.db) return stopDb(port, path.join(local, 'stack'));
    if (!await isOurs(port)) return 'It was not started from Dash. Close it where you started it';
    await kill(pids[port]);
    if (!await until(async () => !await isUp(port), 10)) return 'It is still running';
    remember(port, null);
    return null;
  }
  return { SERVICES, start, stop, isUp, canStop: port => !!(SERVICES[port]?.db || pids[port]) };
};
