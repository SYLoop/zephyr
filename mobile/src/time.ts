// One format for times in lists (drawer Upcoming, Activity): `9:05 AM` today,
// `Tue 9:05 AM` within the coming or past week, `Mar 3` beyond that; `Soon` with no time (it stands alone).
const WEEK = 6 * 86_400_000;

export function when(ts: number | undefined, now = Date.now()): string {
  if (!ts) return 'Soon';
  const d = new Date(ts);
  const n = new Date(now);
  // Newer ICU puts a narrow no-break space before AM; one plain space everywhere.
  const clock = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
  if (d.toDateString() === n.toDateString()) return clock;
  if (Math.abs(ts - now) < WEEK) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${clock}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
