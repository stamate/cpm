import { discoverAllSessions, discoverAllProjects } from '../lib/discovery.js';
import { analyzeSession } from '../lib/session-analyzer.js';
import { getSessionSummary } from '../lib/jsonl-parser.js';
import { getStatsCache } from '../lib/paths.js';
import { MODEL_PRICING, estimateCost, formatCost } from '../lib/token-costs.js';
import { formatTable, colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';
import { formatDuration } from '../lib/time-utils.js';
import fs from 'node:fs/promises';

// ── Period filtering ────────────────────────────────────────────────────────

function getPeriodStart(period) {
  const now = new Date();
  switch (period) {
    case 'today': {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'week': {
      const d = new Date(now);
      d.setDate(d.getDate() - 7);
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'month': {
      const d = new Date(now);
      d.setMonth(d.getMonth() - 1);
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'year': {
      const d = new Date(now);
      d.setFullYear(d.getFullYear() - 1);
      d.setHours(0, 0, 0, 0);
      return d;
    }
    case 'all':
    default:
      return null;
  }
}

function filterByPeriod(sessions, period) {
  const start = getPeriodStart(period);
  if (!start) return sessions;
  return sessions.filter((s) => s.startedAt && s.startedAt >= start);
}

// ── Number formatting ───────────────────────────────────────────────────────

function num(n) {
  if (n == null || isNaN(n)) return '0';
  return Number(n).toLocaleString();
}

// ── Hour-of-day distribution ────────────────────────────────────────────────

function buildHourDistribution(sessions) {
  const buckets = new Array(24).fill(0);

  for (const s of sessions) {
    if (!s.startedAt) continue;
    // Bucket by session start hour
    buckets[s.startedAt.getHours()]++;

    // Also bucket by session end hour if different
    if (s.endedAt && s.endedAt.getHours() !== s.startedAt.getHours()) {
      buckets[s.endedAt.getHours()]++;
    }
  }

  return buckets;
}

function renderHourChart(buckets) {
  const max = Math.max(...buckets, 1);
  const barWidth = 40;
  const lines = [];

  lines.push(c.bold('Activity by Hour:'));
  for (let h = 0; h < 24; h++) {
    const label = String(h).padStart(2, '0');
    const count = buckets[h];
    const barLen = Math.round((count / max) * barWidth);
    const bar = '='.repeat(barLen);
    lines.push(`  ${c.dim(label)} |${c.cyan(bar)}`);
  }

  return lines.join('\n');
}

// ── Deep analysis with progress ─────────────────────────────────────────────

async function deepAnalyze(sessions) {
  const results = [];
  const total = sessions.length;

  for (let i = 0; i < total; i++) {
    const s = sessions[i];
    process.stderr.write(`\rAnalyzing session ${i + 1}/${total}...`);
    try {
      const analysis = await analyzeSession(s.jsonlPath);
      results.push({ session: s, analysis });
    } catch {
      // Skip sessions that fail analysis
    }
  }
  process.stderr.write('\r' + ' '.repeat(40) + '\r');

  return results;
}

// ── Main command ────────────────────────────────────────────────────────────

export async function statsCommand(options) {
  const period = options.period || 'all';
  const needsDeep = !!(options.cost || options.byModel);

  // Discover sessions and projects
  const allSessions = await discoverAllSessions({ sort: 'startedAt', reverse: true });
  const allProjects = await discoverAllProjects();
  const sessions = filterByPeriod(allSessions, period);

  if (sessions.length === 0) {
    console.log('No projects found for the specified period.');
    return;
  }

  // Compute basic stats from session bounds (fast mode)
  const activeSessions = sessions.filter((s) => s.isActive);
  const uniqueProjects = new Set(sessions.map((s) => s.projectPath));

  const dates = sessions
    .filter((s) => s.startedAt)
    .map((s) => s.startedAt)
    .sort((a, b) => a - b);
  const earliestDate = dates[0];
  const latestDate = dates[dates.length - 1];
  const daySpan = earliestDate && latestDate
    ? Math.ceil((latestDate - earliestDate) / (1000 * 60 * 60 * 24))
    : 0;

  const totalWallClock = sessions.reduce((sum, s) => sum + (s.duration || 0), 0);
  const avgSession = sessions.length > 0 ? totalWallClock / sessions.length : 0;

  // Find longest session
  let longestSession = sessions[0];
  for (const s of sessions) {
    if ((s.duration || 0) > (longestSession.duration || 0)) {
      longestSession = s;
    }
  }

  // Hour distribution
  const hourBuckets = buildHourDistribution(sessions);

  // Deep analysis for cost/model breakdown
  let deepResults = null;
  if (needsDeep) {
    deepResults = await deepAnalyze(sessions);
  }

  // Build by-project data (always computed now — it's the primary view)
  const byProject = {};
  for (const s of sessions) {
    const key = s.projectPath || s.projectEncoded;
    if (!byProject[key]) {
      byProject[key] = { sessions: 0, durationMs: 0, messages: 0 };
    }
    byProject[key].sessions++;
    byProject[key].durationMs += s.duration || 0;
    byProject[key].messages += s.messageCount || 0;
  }

  // If we did deep analysis, override with accurate user+assistant counts
  if (deepResults) {
    for (const k of Object.keys(byProject)) byProject[k].messages = 0;
    for (const { session, analysis } of deepResults) {
      const key = session.projectPath || session.projectEncoded;
      if (byProject[key]) {
        byProject[key].messages += analysis.messages.user + analysis.messages.assistant;
      }
    }
  }

  // ── JSON output ─────────────────────────────────────────────────────────
  if (options.json) {
    const data = {
      period,
      overview: {
        totalProjects: uniqueProjects.size,
        totalSessions: sessions.length,
        activeSessions: activeSessions.length,
        earliestDate: earliestDate?.toISOString() ?? null,
        latestDate: latestDate?.toISOString() ?? null,
        daySpan,
      },
      time: {
        totalWallClockMs: totalWallClock,
        avgSessionMs: avgSession,
        longestSessionMs: longestSession?.duration ?? 0,
        longestSessionSlug: longestSession?.slug ?? null,
      },
      hourDistribution: hourBuckets,
      byProject,
    };

    if (deepResults) {
      const modelBreakdown = {};
      let totalMessages = 0;
      let totalToolCalls = 0;
      let totalCost = 0;

      for (const { analysis } of deepResults) {
        totalMessages += analysis.messages.total;
        totalToolCalls += Object.values(analysis.tools).reduce((a, b) => a + b, 0);
        totalCost += analysis.tokens.totalCost;

        for (const [model, info] of Object.entries(analysis.tokens.byModel)) {
          if (!modelBreakdown[model]) {
            modelBreakdown[model] = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, cost: 0 };
          }
          modelBreakdown[model].input += info.input;
          modelBreakdown[model].output += info.output;
          modelBreakdown[model].cacheRead += info.cacheRead;
          modelBreakdown[model].cacheCreate += info.cacheCreate;
          modelBreakdown[model].cost += info.cost;
        }
      }

      data.messages = { total: totalMessages, avgPerSession: Math.round(totalMessages / deepResults.length), totalToolCalls };
      data.tokens = { byModel: modelBreakdown, totalCostCents: totalCost };
    }

    console.log(formatJson(data));
    return;
  }

  // ── Text output ─────────────────────────────────────────────────────────

  const formatDateShort = (d) => {
    if (!d) return '—';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  console.log('');
  console.log(c.bold('=== Claude Code Usage Statistics ==='));
  if (period !== 'all') {
    console.log(c.dim(`  Period: ${period}`));
  }
  console.log('');

  // Overview — projects are the primary metric
  console.log(c.bold('Overview:'));
  console.log(`  Total Projects:  ${c.cyan(num(uniqueProjects.size))}`);
  console.log(`  Total Sessions:  ${c.cyan(num(sessions.length))}`);
  console.log(`  Active Sessions: ${c.cyan(num(activeSessions.length))}`);
  console.log(`  Time Span:       ${c.dim(formatDateShort(earliestDate))} to ${c.dim(formatDateShort(latestDate))} (${daySpan} days)`);
  console.log('');

  // Time
  console.log(c.bold('Time:'));
  console.log(`  Total Wall Clock:  ${formatDuration(totalWallClock)}`);

  if (deepResults) {
    const totalActive = deepResults.reduce((sum, { analysis }) => sum + analysis.activeDuration, 0);
    console.log(`  Total Active Time: ${formatDuration(totalActive)}`);
  }

  console.log(`  Avg Session:       ${formatDuration(avgSession)}`);
  console.log(`  Longest Session:   ${formatDuration(longestSession?.duration ?? 0)} (${c.cyan(longestSession?.slug ?? longestSession?.shortId ?? '—')})`);
  console.log('');

  // Messages
  if (deepResults) {
    let totalMessages = 0;
    let totalToolCalls = 0;

    for (const { analysis } of deepResults) {
      totalMessages += analysis.messages.user + analysis.messages.assistant;
      totalToolCalls += Object.values(analysis.tools).reduce((a, b) => a + b, 0);
    }

    console.log(c.bold('Messages:'));
    console.log(`  Total Messages:    ${num(totalMessages)}`);
    console.log(`  Avg per Session:   ${num(Math.round(totalMessages / deepResults.length))}`);
    console.log(`  Total Tool Calls:  ${num(totalToolCalls)}`);
    console.log('');
  } else {
    // Fast mode — use line counts from discovery
    const totalLines = sessions.reduce((sum, s) => sum + (s.messageCount || 0), 0);
    const sessionsWithMessages = sessions.filter(s => s.messageCount > 0);
    console.log(c.bold('Messages:'));
    console.log(`  Total Entries:     ${num(totalLines)}  ${c.dim('(use --cost for detailed message breakdown)')}`);
    if (sessionsWithMessages.length > 0) {
      console.log(`  Avg per Session:   ${num(Math.round(totalLines / sessionsWithMessages.length))}`);
    }
    console.log('');
  }

  // Token usage / cost (deep mode only)
  if (deepResults && (options.cost || options.byModel)) {
    const modelBreakdown = {};
    let totalCost = 0;

    for (const { analysis } of deepResults) {
      totalCost += analysis.tokens.totalCost;

      for (const [model, info] of Object.entries(analysis.tokens.byModel)) {
        if (!modelBreakdown[model]) {
          modelBreakdown[model] = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, cost: 0 };
        }
        modelBreakdown[model].input += info.input;
        modelBreakdown[model].output += info.output;
        modelBreakdown[model].cacheRead += info.cacheRead;
        modelBreakdown[model].cacheCreate += info.cacheCreate;
        modelBreakdown[model].cost += info.cost;
      }
    }

    console.log(c.bold('Token Usage:'));

    // Table header
    const modelCol = 22;
    const numCol = 14;
    const header =
      c.bold('  ' + 'Model'.padEnd(modelCol)) +
      c.bold('Input'.padStart(numCol)) +
      c.bold('Output'.padStart(numCol)) +
      c.bold('Cache Read'.padStart(numCol)) +
      c.bold('Cache Write'.padStart(numCol)) +
      c.bold('Cost'.padStart(10));
    console.log(header);

    const models = Object.keys(modelBreakdown).sort();
    for (const model of models) {
      const m = modelBreakdown[model];
      const line =
        '  ' + c.cyan(model.padEnd(modelCol)) +
        num(m.input).padStart(numCol) +
        num(m.output).padStart(numCol) +
        num(m.cacheRead).padStart(numCol) +
        num(m.cacheCreate).padStart(numCol) +
        formatCost(m.cost).padStart(10);
      console.log(line);
    }

    // Total row
    const totalLine =
      '  ' + c.bold('Total'.padEnd(modelCol)) +
      ''.padStart(numCol) +
      ''.padStart(numCol) +
      ''.padStart(numCol) +
      ''.padStart(numCol) +
      c.bold(formatCost(totalCost).padStart(10));
    console.log(totalLine);
    console.log('');
  }

  // By project — always shown (project-centric is the default)
  const projectRows = Object.entries(byProject)
    .sort((a, b) => b[1].sessions - a[1].sessions)
    .map(([path, info]) => ({
      project: path.length > 35 ? path.slice(0, 32) + '...' : path,
      sessions: String(info.sessions),
      hours: (info.durationMs / (1000 * 60 * 60)).toFixed(1) + 'h',
      messages: num(info.messages),
    }));

  console.log(c.bold('By Project:'));
  console.log(formatTable(projectRows, [
    { key: 'project', label: 'PROJECT', width: 36 },
    { key: 'sessions', label: 'SESSIONS', align: 'right' },
    { key: 'hours', label: 'HOURS', align: 'right' },
    { key: 'messages', label: 'MESSAGES', align: 'right' },
  ], { separator: '  ' }));
  console.log('');

  // Hour-of-day chart (always shown)
  console.log(renderHourChart(hourBuckets));
  console.log('');
}
