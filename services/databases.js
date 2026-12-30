// Clean stop for the local MongoDB and MySQL of the stack map.
// First it checks who listens on the port: a tunnel to a dev or prod database could sit there, and must never get a shutdown.
const net = require('net'), path = require('path'), { execFile } = require('child_process');
const run = (file, args) => new Promise(res => execFile(file, args, { windowsHide: true, timeout: 20000 }, (err, out) => res(err ? null : out.trim())));

const listener = port => run('powershell.exe', ['-NoProfile', '-Command',
  `Get-NetTCPConnection -State Listen -LocalPort ${+port} | Select-Object -Expand OwningProcess -Unique | ForEach-Object { (Get-Process -Id $_).Path }`]);

// MongoDB's own shutdown command, {shutdown: 1, $db: "admin"}, as one OP_MSG packet.
function mongoShutdown(port) {
  const str = (k, v) => Buffer.concat([Buffer.from([2]), Buffer.from(k + '\0'), int(v.length + 1), Buffer.from(v + '\0')]);
  const int = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const fields = Buffer.concat([Buffer.from([16]), Buffer.from('shutdown\0'), int(1), str('$db', 'admin'), Buffer.from([0])]);
  const body = Buffer.concat([int(0), Buffer.from([0]), int(fields.length + 4), fields]);
  const packet = Buffer.concat([int(16 + body.length), int(1), int(0), int(2013), body]);
  return new Promise(res => {
    const s = net.connect(port, '127.0.0.1', () => s.write(packet));
    s.setTimeout(15000, () => s.destroy());
    s.on('error', () => {}).on('close', () => res()).on('data', () => {});
  });
}
const listening = port => new Promise(res => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }).on('error', () => res(false)); });

// root: the _local/stack folder. Returns null when stopped, else the reason.
async function stopDb(port, root, mongo = port === 27017) {
  const exe = await listener(port), own = path.join(root, mongo ? 'mongo' : 'mysql', 'bin', mongo ? 'mongod.exe' : 'mysqld.exe');
  if (!exe || path.resolve(exe.split('\n').at(-1).trim()).toLowerCase() !== path.resolve(own).toLowerCase() || exe.includes('\n')) return 'Another program uses this port, so Dash left it alone';
  if (mongo) await mongoShutdown(port);
  else await run(path.join(root, 'mysql', 'bin', 'mysqladmin.exe'), ['--no-defaults', '-h', '127.0.0.1', '-P', String(port), '-u', 'root', '--connect-timeout=5', 'shutdown']);
  for (let i = 0; i < 40; i++) { if (!await listening(port)) return null; await new Promise(r => setTimeout(r, 250)); }
  return 'It is still running';
}
module.exports = { stopDb };
