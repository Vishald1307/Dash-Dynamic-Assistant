// The GitHub contribution graph, from the public page github.com/users/<name>/contributions. No login.
// Private work is in it only when "Private contributions" is on in the profile's Contribution settings.
const parse = html => {
  const counts = {};
  for (const m of html.matchAll(/<tool-tip[^>]*\bfor="([\w-]+)"[^>]*>\s*(No|[\d,]+) contribution/g)) counts[m[1]] = m[2] === 'No' ? 0 : +m[2].replace(/,/g, '');
  const days = [];
  for (const [td] of html.matchAll(/<td[^>]*ContributionCalendar-day[^>]*>/g)) {
    const get = name => new RegExp(`\\s${name}="([^"]*)"`).exec(td)?.[1];
    if (/^\d{4}-\d\d-\d\d$/.test(get('data-date') || '')) days.push([get('data-date'), Math.min(4, +get('data-level') || 0), counts[get('id')] || 0]);
  }
  return days.sort((a, b) => a[0] < b[0] ? -1 : 1); // [date, level 0 to 4, count]
};
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Asks year by year: without dates GitHub can answer with an old saved copy. The last 366 days are kept.
const fetchDays = async (user, get = fetch, now = new Date()) => {
  const year = now.getFullYear();
  const pages = await Promise.all([year - 1, year].map(async y => {
    const r = await get(`https://github.com/users/${encodeURIComponent(user)}/contributions?from=${y}-01-01&to=${y}-12-31`, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return parse(await r.text()).filter(d => d[0].startsWith(String(y)));
  }));
  const first = iso(new Date(year, now.getMonth(), now.getDate() - 366)), today = iso(now);
  const days = pages.flat().filter(d => d[0] >= first && d[0] <= today);
  if (days.length < 300) throw new Error('GitHub changed its page');
  return days;
};
module.exports = { parse, fetchDays };

if (require.main === module) {
  const a = require('assert'), row = (d, l, i) => `<td data-date="${d}" id="c-${i}" data-level="${l}" class="ContributionCalendar-day"></td>`;
  a.deepStrictEqual(parse(`${row('2026-12-30', 4, 1)}${row('2026-12-29', 0, 0)}<tool-tip id="t" for="c-0" class="x">No contributions on</tool-tip><tool-tip for="c-1">1,204 contributions on</tool-tip>`), [['2026-12-29', 0, 0], ['2026-12-30', 4, 1204]]);
  if (process.argv[2]) fetchDays(process.argv[2]).then(d => console.log(d.length, d[0][0], d.at(-1)[0], 'total', d.reduce((n, x) => n + x[2], 0), d.filter(x => x[2]).map(x => x[0]).join(' ')));
  console.log('contributions ok');
}
