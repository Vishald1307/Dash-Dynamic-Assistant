// Google Calendar through the claude CLI: Dash has no calendar login of its own, so it asks Claude to call
// the read-only list_events tool once and reads the tool's raw answer, never the model's own words.
const TOOL = 'mcp__claude_ai_Google_Calendar__';
const WRITES = ['create_event', 'update_event', 'delete_event', 'respond_to_event'].map(t => TOOL + t);
const ARGS = ['-p', '--model', 'haiku', '--disable-slash-commands', '--no-session-persistence',
  '--system-prompt', `Load the tool ${TOOL}list_events with ToolSearch, call it once exactly as asked, then reply only: ok`,
  '--tools', 'ToolSearch', '--allowedTools', TOOL + 'list_events', '--disallowedTools', WRITES.join(','),
  '--setting-sources', 'local', '--output-format', 'stream-json', '--verbose'];

const pad = n => String(n).padStart(2, '0');
function localIso(d) {
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T00:00:00${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
// Today and tomorrow, midnight to midnight in this computer's time zone.
function question(now = new Date()) {
  const day = n => localIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  return `Call list_events with startTime ${day(0)}, endTime ${day(2)}, orderBy startTime, pageSize 50.`;
}

function https(...urls) {
  for (const u of urls) try { if (new URL(u).protocol === 'https:') return u; } catch {}
  return null;
}

const NOT_MEETINGS = /working_?location|out_?of_?office|focus_?time|birthday/i;
function toMeeting(e) {
  if (!e || typeof e !== 'object' || /cancelled/i.test(e.status) || NOT_MEETINGS.test(e.eventType)) return null;
  if (Array.isArray(e.attendees) && e.attendees.some(a => a?.self && /declined/i.test(a.responseStatus))) return null;
  const start = Date.parse(e.start?.dateTime), end = Date.parse(e.end?.dateTime); // all-day events have no dateTime
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const title = (typeof e.summary === 'string' ? e.summary : '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'No title';
  return { title, start, end, link: https(e.conferenceUrl, e.conferenceData?.videoEntryPoint?.uri) };
}

// First list wins, so a calendar event keeps its link over the same meeting learned from a reminder popup.
function merge(...lists) {
  const seen = new Map();
  for (const m of lists.flat()) {
    const key = `${m.title}|${m.start}`;
    if (!seen.has(key)) seen.set(key, m);
  }
  return [...seen.values()].sort((a, b) => a.start - b.start);
}

// stream-json text -> { ok, meetings } or { ok: false, error } in words you can act on.
function parse(text) {
  let call = null, said = '';
  for (const line of String(text).split('\n')) {
    let l;
    try { l = JSON.parse(line); } catch { continue; }
    if (l?.type === 'result') said = String(l.result || '');
    for (const c of Array.isArray(l?.message?.content) ? l.message.content : []) {
      if (c.type === 'tool_use' && c.name === TOOL + 'list_events') call = c.id;
      if (c.type !== 'tool_result' || !call || c.tool_use_id !== call) continue;
      if (c.is_error) return { ok: false, error: 'Google Calendar refused. Reconnect it in Claude' };
      const body = typeof c.content === 'string' ? c.content : (c.content || []).map(x => x.text || '').join('');
      try {
        const events = JSON.parse(body).events ?? [];
        return { ok: true, meetings: merge(events.map(toMeeting).filter(Boolean)) };
      } catch { return { ok: false, error: 'Calendar answer was not readable' }; }
    }
  }
  if (/log ?in|authenticat|oauth/i.test(said)) return { ok: false, error: 'Claude is logged out. Run claude auth login' };
  if (/limit/i.test(said)) return { ok: false, error: 'Claude usage limit reached' };
  return { ok: false, error: call ? 'No answer from Google Calendar' : 'Google Calendar is not connected in Claude' };
}

module.exports = { ARGS, question, parse, merge };

// Self-check: node calendar.js
if (require.main === module) {
  const assert = require('assert');
  const at = (h, d = 30) => ({ dateTime: `2026-12-${d}T${pad(h)}:00:00+05:30` });
  const ev = (summary, s, e, more) => ({ summary, start: at(s), end: at(e), status: 'confirmed', eventType: 'DEFAULT', ...more });
  const stream = (body, is_error) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't0', name: 'ToolSearch' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: [{ type: 'tool_reference' }] }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: TOOL + 'list_events' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error, content: body }] } },
  ].map(x => JSON.stringify(x)).join('\n') + '\nnot json';
  const r = parse(stream(JSON.stringify({ events: [
    ev('Late', 17, 18, { conferenceUrl: 'https://meet.google.com/a' }), ev('Early', 9, 10, { conferenceUrl: 'javascript:alert(1)' }),
    ev('Early', 9, 10), ev('Gone', 11, 12, { status: 'cancelled' }), ev('Home', 11, 12, { eventType: 'WORKING_LOCATION' }),
    ev('No', 11, 12, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    ev('Others said no', 12, 13, { attendees: [{ responseStatus: 'declined' }, { self: true, responseStatus: 'accepted' }] }),
    { summary: 'All day', start: { date: '2026-12-30' }, end: { date: '2026-12-31' } }, ev('Backwards', 5, 4), ev(null, 20, 21), null, 7,
  ] })));
  assert(r.ok);
  assert.deepStrictEqual(r.meetings.map(m => [m.title, m.link]), [['Early', null], ['Others said no', null], ['Late', 'https://meet.google.com/a'], ['No title', null]]);
  assert.deepStrictEqual(parse(stream('{"events":[]}')), { ok: true, meetings: [] });
  assert(/not readable/.test(parse(stream('cut off {')).error));
  assert(/refused/.test(parse(stream('x', true)).error));
  assert(/not connected/.test(parse('').error));
  assert(/logged out/.test(parse('{"type":"result","result":"Not logged in. Please run /login"}').error));
  const toast = { title: 'Late', start: r.meetings[2].start, link: null };
  assert.strictEqual(merge(r.meetings, [toast]).length, 4);
  assert(merge(r.meetings, [toast])[2].link);
  assert(/startTime 2026-12-31T00:00:00\S+, endTime 2027-01-02T00:00:00/.test(question(new Date(2026, 11, 31, 23, 50))));
  console.log('calendar ok');
}
