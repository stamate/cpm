import { discoverAllProjects } from '../lib/discovery.js';
import { formatTable, colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';
import { formatRelative, formatDuration } from '../lib/time-utils.js';

/** Format bytes to human-readable size string. */
function formatSize(bytes) {
  if (bytes == null || bytes === 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const value = bytes / Math.pow(k, i);

  return i === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[i]}`;
}

/** Sort comparators for project fields (used by the default `list` command). */
const SORT_COMPARATORS = {
  name: (a, b) => (a.decodedPath || '').localeCompare(b.decodedPath || ''),
  sessions: (a, b) => b.sessionCount - a.sessionCount,
  size: (a, b) => b.totalSize - a.totalSize,
  recent: (a, b) => {
    const aTime = a.lastActive ? a.lastActive.getTime() : 0;
    const bTime = b.lastActive ? b.lastActive.getTime() : 0;
    return bTime - aTime;
  },
};

export async function projectsCommand(options) {
  const projects = await discoverAllProjects();

  if (projects.length === 0) {
    console.log('No projects found.');
    return;
  }

  // Sort
  const comparator = SORT_COMPARATORS[options.sort] || SORT_COMPARATORS.recent;
  projects.sort(comparator);

  // JSON output
  if (options.json) {
    console.log(formatJson(projects));
    return;
  }

  // Totals for summary
  const totalSessions = projects.reduce((sum, p) => sum + p.sessionCount, 0);
  const totalSize = projects.reduce((sum, p) => sum + p.totalSize, 0);

  // Build table rows
  const rows = projects.map((p) => ({
    project: c.yellow(p.decodedPath || p.encodedName),
    sessions: p.sessionCount,
    subagents: p.subagentCount,
    size: formatSize(p.totalSize),
    lastActive: p.lastActive ? formatRelative(p.lastActive) : '\u2014',
    memory: p.hasMemory ? 'Yes' : '\u2014',
  }));

  // Define columns
  const columns = [
    { key: 'project', label: 'PROJECT' },
    { key: 'sessions', label: 'SESSIONS', align: 'right' },
    { key: 'subagents', label: 'SUBAGENTS', align: 'right' },
    { key: 'size', label: 'SIZE', align: 'right' },
    { key: 'lastActive', label: 'LAST ACTIVE' },
    { key: 'memory', label: 'MEMORY' },
  ];

  console.log(formatTable(rows, columns));
  console.log('');
  console.log(
    c.dim(
      `${projects.length} projects, ${totalSessions} total sessions, ${formatSize(totalSize)} total size`,
    ),
  );
}
