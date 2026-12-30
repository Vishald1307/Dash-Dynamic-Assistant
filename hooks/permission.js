// Claude Code PermissionRequest hook: asks Dash, prints Dash's allow/deny decision.
// No answer (Dash closed, timed out, or you answered in Claude) prints nothing, so Claude shows its own dialog.
let input = '';
process.stdin.on('data', c => (input += c));
process.stdin.on('end', async () => {
  try {
    const r = await fetch('http://127.0.0.1:47800/permission', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: input.replace(/^﻿/, '') || '{}',
      signal: AbortSignal.timeout(28000),
    });
    if (r.status === 200) process.stdout.write(await r.text());
  } catch {}
  process.exit(0);
});
