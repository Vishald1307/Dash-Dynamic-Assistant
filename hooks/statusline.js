// Claude Code status line: sends the rate limits to Dash and prints a short usage line for the terminal.
// Only terminal (CLI) sessions run a status line; the desktop app does not.
let input = '';
process.stdin.on('data', c => (input += c));
process.stdin.on('end', () => {
  let d = {};
  try { d = JSON.parse(input.replace(/^﻿/, '')); } catch {}
  const r = d.rate_limits || {};
  const pct = w => (w && w.used_percentage != null ? Math.round(w.used_percentage) + '%' : null);
  console.log([d.model?.display_name, pct(r.five_hour) && '5h ' + pct(r.five_hour), pct(r.seven_day) && '7d ' + pct(r.seven_day)].filter(Boolean).join('  '));
  if (!d.rate_limits) return;
  fetch('http://127.0.0.1:47800/usage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rate_limits: d.rate_limits }),
    signal: AbortSignal.timeout(500),
  }).catch(() => {}).finally(() => process.exit(0));
});
