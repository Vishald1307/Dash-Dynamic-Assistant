// Claude Code hook: forwards the hook's stdin JSON to Dash.
// Never slows or breaks Claude: no output, 1s cap, always exit 0 (also when Dash is not running).
let input = '';
process.stdin.on('data', c => (input += c));
process.stdin.on('end', () => {
  fetch('http://127.0.0.1:47800/hook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: input.replace(/^﻿/, '') || '{}', // PowerShell pipes add a BOM
    signal: AbortSignal.timeout(1000),
  })
    .catch(() => {})
    .finally(() => process.exit(0));
});
