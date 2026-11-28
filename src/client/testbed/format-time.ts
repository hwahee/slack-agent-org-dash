/**
 * Time on the dashboard, as the shared widgets show it (docs/testbed/dashboard.md §4):
 * local clock time, elapsed time and "how long ago".
 */
import { mmss } from './use-now';
import { localTime } from './views/event-display';

/**
 * `HH:MM:SS.mmm` of a UTC ISO time, in the browser's time zone.
 * @public
 */
export function formatLocalTime(ts: string): string {
  return localTime(ts);
}

/**
 * Elapsed time as `mm:ss` (minutes may pass 59), as the open Run shows it.
 * @public
 */
export function formatDuration(ms: number): string {
  return mmss(ms);
}

/**
 * How long ago `ts` was, in the page's language (`3분 전`, `3 minutes ago`).
 * @public
 */
export function formatRelative(ts: string, now = Date.now(), lang?: string): string {
  const seconds = Math.round((Date.parse(ts) - now) / 1000);
  const format = new Intl.RelativeTimeFormat(lang ?? document.documentElement.lang ?? 'en', {
    numeric: 'auto',
  });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(seconds, 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}
