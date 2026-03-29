import { colors } from './formatters/table.js';

/**
 * Format a duration in milliseconds to a human-readable string.
 *
 * Examples: "2h 15m", "45m", "3d 1h", "< 1m"
 *
 * @param {number} ms - Duration in milliseconds
 * @returns {string}
 */
export function formatDuration(ms) {
  if (ms == null || isNaN(ms)) return '—';

  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    const remainHours = hours % 24;
    return remainHours > 0 ? `${days}d ${remainHours}h` : `${days}d`;
  }

  if (hours > 0) {
    const remainMinutes = minutes % 60;
    return remainMinutes > 0 ? `${hours}h ${remainMinutes}m` : `${hours}h`;
  }

  if (minutes > 0) {
    return `${minutes}m`;
  }

  return '< 1m';
}

/**
 * Format a date/timestamp to "YYYY-MM-DD HH:MM" local time.
 *
 * @param {string|number|Date} isoOrMs - ISO string, epoch ms, or Date
 * @returns {string}
 */
export function formatDate(isoOrMs) {
  if (!isoOrMs) return '—';

  const d = new Date(isoOrMs);
  if (isNaN(d.getTime())) return '—';

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');

  return `${year}-${month}-${day} ${hours}:${mins}`;
}

/**
 * Format a timestamp as a relative time string.
 *
 * Examples: "2 hours ago", "3 days ago", "just now"
 *
 * @param {string|number|Date} isoOrMs - ISO string, epoch ms, or Date
 * @returns {string}
 */
export function formatRelative(isoOrMs) {
  if (!isoOrMs) return '—';

  const d = new Date(isoOrMs);
  if (isNaN(d.getTime())) return '—';

  const now = Date.now();
  const diffMs = now - d.getTime();

  if (diffMs < 0) return 'in the future';

  const seconds = Math.floor(diffMs / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const weeks = Math.floor(days / 7);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);

  if (seconds < 60) return 'just now';
  if (minutes === 1) return '1 minute ago';
  if (minutes < 60) return `${minutes} minutes ago`;
  if (hours === 1) return '1 hour ago';
  if (hours < 24) return `${hours} hours ago`;
  if (days === 1) return '1 day ago';
  if (days < 7) return `${days} days ago`;
  if (weeks === 1) return '1 week ago';
  if (weeks < 5) return `${weeks} weeks ago`;
  if (months === 1) return '1 month ago';
  if (months < 12) return `${months} months ago`;
  if (years === 1) return '1 year ago';
  return `${years} years ago`;
}

/**
 * Return a colored duration string:
 *   - green:  < 1 hour
 *   - yellow: 1–4 hours
 *   - red:    > 4 hours
 *
 * @param {number} ms - Duration in milliseconds
 * @returns {string} ANSI-colored duration string
 */
export function colorDuration(ms) {
  const text = formatDuration(ms);

  if (ms == null || isNaN(ms)) return text;

  const hours = ms / (1000 * 60 * 60);

  if (hours < 1) return colors.green(text);
  if (hours <= 4) return colors.yellow(text);
  return colors.red(text);
}
