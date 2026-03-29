import { discoverAllProjects, discoverAllSessions, getSubagentInfo } from '../lib/discovery.js';
import { analyzeSession } from '../lib/session-analyzer.js';
import { formatJson } from '../lib/formatters/json.js';
import { colors as c } from '../lib/formatters/table.js';
import { formatDuration, formatDate, colorDuration } from '../lib/time-utils.js';
import { formatCost } from '../lib/token-costs.js';
import { formatRelative } from '../lib/time-utils.js';
import { join } from 'node:path';

/** Format a number with locale-aware thousands separators. */
function fmtNum(n) {
  if (n == null || isNaN(n)) return '0';
  return Number(n).toLocaleString();
}

/** Format bytes to human-readable size string. */
function formatSize(bytes) {
  if (bytes == null || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const value = bytes / Math.pow(k, i);
  return i === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[i]}`;
}

/** Labeled line: "Label:    value" with colored label. */
function label(name, value, padTo = 12) {
  return `${c.cyan(name.padEnd(padTo))} ${value}`;
}

export async function showCommand(projectSubstring, options) {
  // Find matching project
  const projects = await discoverAllProjects();
  const matches = projects.filter((p) => {
    const decoded = p.decodedPath || '';
    const encoded = p.encodedName || '';
    return (
      decoded === projectSubstring ||
      encoded === projectSubstring ||
      decoded.includes(projectSubstring) ||
      encoded.includes(projectSubstring)
    );
  });

  if (matches.length === 0) {
    console.error(c.red(`No project found matching "${projectSubstring}"`));
    process.exit(1);
  }

  if (matches.length > 1) {
    console.error(c.red(`Ambiguous match "${projectSubstring}" — matches ${matches.length} projects:`));
    for (const m of matches) {
      console.error(`  ${m.decodedPath}`);
    }
    process.exit(1);
  }

  const project = matches[0];

  // Get all sessions for this project
  const sessions = await discoverAllSessions({ project: project.encodedName });

  if (sessions.length === 0) {
    console.log(`Project ${c.yellow(project.decodedPath)} has no sessions.`);
    return;
  }

  // Deep-analyze every session
  const analyses = [];
  for (const session of sessions) {
    try {
      const analysis = await analyzeSession(session.jsonlPath);
      analyses.push({ session, analysis });
    } catch {
      // skip sessions that fail to parse
    }
  }

  // Count subagents across all sessions
  let totalSubagents = 0;
  for (const session of sessions) {
    const sessionDir = join(project.projectDir, session.sessionId);
    try {
      const agents = await getSubagentInfo(sessionDir);
      totalSubagents += agents.length;
    } catch {
      // no subagents
    }
  }

  // Aggregate stats
  let totalWallClock = 0;
  let totalActive = 0;
  const totalMessages = { user: 0, assistant: 0, progress: 0, system: 0, total: 0 };
  const totalTokens = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, totalCost: 0 };
  const toolUsage = {};
  let firstDate = null;
  let lastDate = null;

  for (const { analysis } of analyses) {
    totalWallClock += analysis.wallClockDuration || 0;
    totalActive += analysis.activeDuration || 0;

    totalMessages.user += analysis.messages.user;
    totalMessages.assistant += analysis.messages.assistant;
    totalMessages.progress += analysis.messages.progress;
    totalMessages.system += analysis.messages.system;
    totalMessages.total += analysis.messages.total;

    totalTokens.input += analysis.tokens.input;
    totalTokens.output += analysis.tokens.output;
    totalTokens.cacheRead += analysis.tokens.cacheRead;
    totalTokens.cacheCreate += analysis.tokens.cacheCreate;
    totalTokens.totalCost += analysis.tokens.totalCost;

    for (const [tool, count] of Object.entries(analysis.tools)) {
      toolUsage[tool] = (toolUsage[tool] || 0) + count;
    }

    if (analysis.startedAt) {
      if (!firstDate || analysis.startedAt < firstDate) firstDate = analysis.startedAt;
    }
    if (analysis.endedAt) {
      if (!lastDate || analysis.endedAt > lastDate) lastDate = analysis.endedAt;
    }
  }

  // JSON output
  if (options.json) {
    console.log(formatJson({
      project: project.decodedPath,
      sessions: sessions.length,
      subagents: totalSubagents,
      size: project.totalSize,
      firstUsed: firstDate,
      lastUsed: lastDate,
      wallClockDuration: totalWallClock,
      activeDuration: totalActive,
      messages: totalMessages,
      tokens: totalTokens,
      tools: toolUsage,
      sessionList: sessions.map((s) => ({
        id: s.shortId,
        slug: s.slug,
        startedAt: s.startedAt,
        duration: s.duration,
        messageCount: s.messageCount,
      })),
    }));
    return;
  }

  // ── Header ──────────────────────────────────────────────────────────────
  console.log('');
  console.log(label('Project:', c.yellow(project.decodedPath)));
  console.log(label('Sessions:', String(sessions.length)));
  console.log(label('Subagents:', String(totalSubagents)));
  console.log(label('Size:', formatSize(project.totalSize)));

  // ── Timing ──────────────────────────────────────────────────────────────
  console.log('');
  const firstStr = firstDate
    ? `${formatDate(firstDate)} (${formatRelative(firstDate)})`
    : '\u2014';
  const lastStr = lastDate
    ? `${formatDate(lastDate)} (${formatRelative(lastDate)})`
    : '\u2014';
  console.log(label('First Used:', firstStr));
  console.log(label('Last Used:', lastStr));
  console.log(label('Total Time:', `${colorDuration(totalWallClock)} (wall clock)`));
  console.log(label('Active Time:', colorDuration(totalActive)));

  // ── Messages ────────────────────────────────────────────────────────────
  console.log('');
  const msgParts = [
    `user: ${totalMessages.user}`,
    `assistant: ${totalMessages.assistant}`,
    `progress: ${totalMessages.progress}`,
  ];
  console.log(label('Messages:', `${fmtNum(totalMessages.total)} total (${msgParts.join(', ')})`));

  // ── Tokens ──────────────────────────────────────────────────────────────
  const tokenParts = [
    `Input: ${fmtNum(totalTokens.input)}`,
    `Output: ${fmtNum(totalTokens.output)}`,
    `Cache Read: ${fmtNum(totalTokens.cacheRead)}`,
  ];
  console.log(label('Tokens:', tokenParts.join(' | ')));
  console.log(label('Est. Cost:', c.magenta(formatCost(totalTokens.totalCost))));

  // ── Tool Usage ──────────────────────────────────────────────────────────
  const toolEntries = Object.entries(toolUsage);
  if (toolEntries.length > 0) {
    console.log('');
    console.log(c.bold('Tool Usage:'));
    toolEntries.sort((a, b) => b[1] - a[1]);
    const maxNameLen = Math.max(...toolEntries.map(([name]) => name.length));
    for (const [name, count] of toolEntries) {
      console.log(`  ${name.padEnd(maxNameLen)}  ${c.cyan(String(count))} calls`);
    }
  }

  // ── Sessions list ───────────────────────────────────────────────────────
  console.log('');
  console.log(c.bold('Sessions:'));

  // Sort sessions by start date
  const sortedSessions = [...sessions].sort((a, b) => {
    const aTime = a.startedAt ? a.startedAt.getTime() : 0;
    const bTime = b.startedAt ? b.startedAt.getTime() : 0;
    return aTime - bTime;
  });

  for (const s of sortedSessions) {
    const id = c.dim(`[${s.shortId}]`);
    const slug = (s.slug || '').padEnd(24);
    const date = s.startedAt ? formatDate(s.startedAt) : '\u2014';
    const dur = s.duration != null ? formatDuration(s.duration) : '\u2014';
    const lines = `${s.messageCount} lines`;
    console.log(`  ${id} ${slug} ${date}  ${dur.padStart(6)}  ${c.dim(lines)}`);
  }

  console.log('');
}
