import { discoverAllSessions } from '../lib/discovery.js';
import { getSessionBounds } from '../lib/jsonl-parser.js';
import { colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';

// ── Color cycling for projects ──────────────────────────────────────────────

const PROJECT_COLORS = [c.cyan, c.yellow, c.green, c.magenta, c.red];

function getProjectColor(projectPath, colorMap) {
  if (!colorMap.has(projectPath)) {
    const idx = colorMap.size % PROJECT_COLORS.length;
    colorMap.set(projectPath, PROJECT_COLORS[idx]);
  }
  return colorMap.get(projectPath);
}

// ── Period calculation ──────────────────────────────────────────────────────

function getPeriodRange(period) {
  const now = new Date();

  switch (period) {
    case 'today': {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      return { start, end };
    }
    case 'week': {
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      start.setHours(0, 0, 0, 0);
      return { start, end };
    }
    case 'month': {
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      const start = new Date(now);
      start.setDate(start.getDate() - 29);
      start.setHours(0, 0, 0, 0);
      return { start, end };
    }
    default:
      return getPeriodRange('week');
  }
}

// ── Day/date helpers ────────────────────────────────────────────────────────

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dayLabel(date) {
  const day = DAY_NAMES[date.getDay()];
  const dd = String(date.getDate()).padStart(2, '0');
  return `${day} ${dd}`;
}

function generateDays(start, end) {
  const days = [];
  const cur = new Date(start);
  while (cur <= end) {
    days.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

// ── Session span clipping ────────────────────────────────────────────────────

/**
 * Maximum columns a session can visually span before we clip it.
 * 8 columns = 4 hours at 30-min resolution. Sessions longer than this
 * on a given day are likely idle for long stretches, so we only show
 * markers at the start and end positions.
 */
const MAX_SPAN_COLS = 8;

/**
 * How many columns to paint at the start/end when a span is clipped.
 */
const CLIP_EDGE_COLS = 2;

/**
 * Paint a session's activity onto a grid array, clipping long spans.
 *
 * For sessions spanning <= MAX_SPAN_COLS columns, fills the full range.
 * For longer spans, paints CLIP_EDGE_COLS at the start and end, with a
 * single dot marker midway to hint at the gap.
 */
function paintSessionOnGrid(grid, startCol, endCol, colorFn, gridWidth) {
  const span = endCol - startCol + 1;

  if (span <= MAX_SPAN_COLS) {
    // Short enough — paint the full range
    for (let col = startCol; col <= endCol; col++) {
      grid[col] = colorFn('=');
    }
  } else {
    // Long span — paint edges only
    for (let i = 0; i < CLIP_EDGE_COLS; i++) {
      if (startCol + i <= endCol) grid[startCol + i] = colorFn('=');
      if (endCol - i >= startCol) grid[endCol - i] = colorFn('=');
    }
    // Place a dot marker in the middle to indicate a gap
    const mid = Math.floor((startCol + endCol) / 2);
    if (grid[mid] === ' ') {
      grid[mid] = colorFn('·');
    }
  }
}

// ── Grid rendering: week/month (day rows, hour columns) ────────────────────

function renderDayHourGrid(sessions, days, colorMap) {
  // 24 columns, each = 1 hour
  const gridWidth = 48; // 2 chars per hour
  const hoursPerCol = 0.5; // each column = 30 minutes

  const lines = [];

  // Header: hour labels
  const hourLabels = [];
  for (let h = 0; h < 24; h += 2) {
    hourLabels.push(String(h).padStart(2, '0'));
  }
  const headerPad = '          ';
  lines.push(headerPad + '  ' + hourLabels.join('  '));

  for (const day of days) {
    const dk = dateKey(day);
    const dayStart = new Date(day);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(day);
    dayEnd.setHours(23, 59, 59, 999);

    // Build a character grid for this day
    const grid = new Array(gridWidth).fill(' ');

    // Find sessions that overlap this day
    for (const s of sessions) {
      if (!s.startedAt || !s.endedAt) continue;
      // Check overlap with this day
      if (s.endedAt < dayStart || s.startedAt > dayEnd) continue;

      const colorFn = getProjectColor(s.projectPath, colorMap);
      const overlapStart = s.startedAt < dayStart ? dayStart : s.startedAt;
      const overlapEnd = s.endedAt > dayEnd ? dayEnd : s.endedAt;

      // Map to grid columns
      const startMinutes = overlapStart.getHours() * 60 + overlapStart.getMinutes();
      const endMinutes = overlapEnd.getHours() * 60 + overlapEnd.getMinutes();

      const startCol = Math.floor(startMinutes / 30);
      const endCol = Math.min(gridWidth - 1, Math.floor(endMinutes / 30));

      paintSessionOnGrid(grid, startCol, endCol, colorFn, gridWidth);
    }

    const label = dayLabel(day);
    lines.push(`${c.dim(label.padEnd(8))}  |${grid.join('')}|`);
  }

  return lines;
}

// ── Grid rendering: today (session rows, hour columns) ──────────────────────

function renderTodayGrid(sessions, colorMap) {
  const gridWidth = 48; // 2 chars per hour (30-min resolution)
  const lines = [];

  // Header
  const hourLabels = [];
  for (let h = 0; h < 24; h += 2) {
    hourLabels.push(String(h).padStart(2, '0'));
  }
  lines.push('       ' + hourLabels.join('  '));

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date(today);
  todayEnd.setHours(23, 59, 59, 999);

  // Filter to sessions that overlap today
  const todaySessions = sessions.filter((s) => {
    if (!s.startedAt) return false;
    return !(s.endedAt < today || s.startedAt > todayEnd);
  });

  if (todaySessions.length === 0) {
    lines.push(c.dim('       No activity today.'));
    return lines;
  }

  for (const s of todaySessions) {
    const colorFn = getProjectColor(s.projectPath, colorMap);
    const grid = new Array(gridWidth).fill(' ');

    const overlapStart = s.startedAt < today ? today : s.startedAt;
    const overlapEnd = s.endedAt > todayEnd ? todayEnd : s.endedAt;

    const startMinutes = overlapStart.getHours() * 60 + overlapStart.getMinutes();
    const endMinutes = overlapEnd.getHours() * 60 + overlapEnd.getMinutes();

    const startCol = Math.floor(startMinutes / 30);
    const endCol = Math.min(gridWidth - 1, Math.floor(endMinutes / 30));

    paintSessionOnGrid(grid, startCol, endCol, colorFn, gridWidth);

    lines.push(`       |${grid.join('')}|`);
  }

  return lines;
}

// ── Main command ────────────────────────────────────────────────────────────

export async function timelineCommand(options) {
  const period = options.period || 'week';
  const { start, end } = getPeriodRange(period);

  // Discover sessions (optionally filtered by project)
  const allSessions = await discoverAllSessions({
    project: options.project || undefined,
    sort: 'startedAt',
    reverse: false,
  });

  // Filter to sessions that overlap with the period
  const sessions = allSessions.filter((s) => {
    if (!s.startedAt) return false;
    const sessionEnd = s.endedAt || s.startedAt;
    return !(sessionEnd < start || s.startedAt > end);
  });

  // ── JSON output ─────────────────────────────────────────────────────────
  if (options.json) {
    const data = sessions.map((s) => ({
      sessionId: s.sessionId,
      shortId: s.shortId,
      projectPath: s.projectPath,
      startedAt: s.startedAt?.toISOString() ?? null,
      endedAt: s.endedAt?.toISOString() ?? null,
      slug: s.slug,
    }));

    console.log(formatJson({
      period,
      rangeStart: start.toISOString(),
      rangeEnd: end.toISOString(),
      sessionCount: sessions.length,
      sessions: data,
    }));
    return;
  }

  // ── Text output ─────────────────────────────────────────────────────────
  const colorMap = new Map();

  const periodLabels = {
    today: 'today',
    week: 'last 7 days',
    month: 'last 30 days',
  };

  const uniqueProjects = new Set(sessions.map((s) => s.projectPath));

  console.log('');
  console.log(c.bold(`Project Activity (${periodLabels[period] || period})`));
  console.log('');

  let lines;
  if (period === 'today') {
    lines = renderTodayGrid(sessions, colorMap);
  } else {
    const days = generateDays(start, end);
    lines = renderDayHourGrid(sessions, days, colorMap);
  }

  for (const line of lines) {
    console.log(line);
  }

  console.log('');

  // Legend — project-focused
  const legendParts = [c.dim('Legend:'), '= active session'];

  if (uniqueProjects.size > 1) {
    const projectList = [...colorMap.entries()]
      .map(([path, colorFn]) => {
        const name = path.split('/').pop() || path;
        return colorFn(name);
      })
      .slice(0, 5);
    legendParts.push(c.dim('  Projects:'), projectList.join(', '));
  }

  console.log(legendParts.join(' '));
  console.log(c.dim(`${uniqueProjects.size} projects, ${sessions.length} sessions shown`));
  console.log('');
}
