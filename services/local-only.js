// Preloaded into every Node service the stack map starts: refuses each connection that leaves this laptop.
// _local/no-egress-preload.js misses net.connect(port, host), which database drivers use; there Node passes
// the options wrapped in an array.
const net = require('net');
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|localhost)$/i;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let o = args[0];
  if (Array.isArray(o)) o = o[0];
  const host = o && typeof o === 'object' ? (o.path ? 'localhost' : o.host || 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (LOOPBACK.test(host)) return connect.apply(this, args);
  console.log(`[local only] blocked ${host}`);
  process.nextTick(() => this.destroy(Object.assign(new Error(`Local only: ${host} is blocked`), { code: 'ECONNREFUSED' })));
  return this;
};
