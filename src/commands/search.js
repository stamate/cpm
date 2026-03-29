import { discoverAllSessions } from '../lib/discovery.js';
import { parseJsonl } from '../lib/jsonl-parser.js';
import { colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';
import { formatDate } from '../lib/time-utils.js';

// ── Text extraction ─────────────────────────────────────────────────────────

/**
 * Extract plain text from a message entry's content field.
 * Content can be a plain string or an array of content blocks.
 */
function extractText(message) {
  if (!message) return '';

  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

// ── Highlight matched text ──────────────────────────────────────────────────

function highlightMatch(text, query) {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) return text;

  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + query.length);
  const after = text.slice(idx + query.length);

  return before + c.bold(match) + after;
}

// ── Snippet extraction ──────────────────────────────────────────────────────

function extractSnippet(text, query, contextChars) {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) return null;

  // Default context: show ~80 chars around the match
  const ctx = contextChars > 0 ? contextChars : 80;
  const start = Math.max(0, idx - ctx);
  const end = Math.min(text.length, idx + query.length + ctx);

  let snippet = text.slice(start, end);

  // Clean up whitespace
  snippet = snippet.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();

  // Add ellipsis
  if (start > 0) snippet = '...' + snippet;
  if (end < text.length) snippet = snippet + '...';

  return snippet;
}

// ── Entry type filter ───────────────────────────────────────────────────────

function shouldInclude(entryType, typeFilter) {
  if (typeFilter === 'all') {
    // Include user/assistant; skip progress, system, file-history-snapshot
    return entryType === 'user' || entryType === 'assistant' || entryType === 'human';
  }
  if (typeFilter === 'user') {
    return entryType === 'user' || entryType === 'human';
  }
  if (typeFilter === 'assistant') {
    return entryType === 'assistant';
  }
  return false;
}

// ── Main command ────────────────────────────────────────────────────────────

export async function searchCommand(query, options) {
  if (!query || !query.trim()) {
    console.error('Please provide a search query.');
    process.exitCode = 1;
    return;
  }

  const typeFilter = options.type || 'all';
  const limit = parseInt(options.limit, 10) || 20;
  const contextChars = parseInt(options.context, 10) || 0;

  // Discover sessions (optionally filtered by project via -p/--project)
  const sessions = await discoverAllSessions({
    project: options.project || undefined,
    sort: 'startedAt',
    reverse: true,
  });

  if (sessions.length === 0) {
    console.log('No projects found.');
    return;
  }

  const lowerQuery = query.toLowerCase();
  const results = [];
  const matchedProjectPaths = new Set();
  let currentProject = null;

  for (const session of sessions) {
    if (results.length >= limit) break;

    // Track project-level progress
    if (session.projectPath !== currentProject) {
      currentProject = session.projectPath;
      const projectName = currentProject.split('/').pop() || currentProject;
      process.stderr.write(`\rSearching ${projectName}...` + ' '.repeat(20));
    }

    try {
      for await (const entry of parseJsonl(session.jsonlPath)) {
        if (results.length >= limit) break;

        const entryType = entry.type;
        if (!shouldInclude(entryType, typeFilter)) continue;

        const text = extractText(entry.message);
        if (!text) continue;

        if (text.toLowerCase().includes(lowerQuery)) {
          const snippet = extractSnippet(text, query, contextChars);
          if (!snippet) continue;

          const timestamp = entry.timestamp || entry.createdAt || entry.created_at || null;
          const role = (entryType === 'human' || entryType === 'user') ? 'user' : 'assistant';

          results.push({
            sessionId: session.shortId,
            sessionFullId: session.sessionId,
            projectPath: session.projectPath,
            timestamp,
            role,
            snippet,
          });

          matchedProjectPaths.add(session.projectPath);
        }
      }
    } catch {
      // Skip sessions that fail to parse
    }
  }

  // Clear progress
  process.stderr.write('\r' + ' '.repeat(50) + '\r');

  // ── JSON output ─────────────────────────────────────────────────────────
  if (options.json) {
    console.log(formatJson({
      query,
      totalMatches: results.length,
      projectsMatched: matchedProjectPaths.size,
      results,
    }));
    return;
  }

  // ── Text output ─────────────────────────────────────────────────────────
  if (results.length === 0) {
    console.log(`No matches found for "${query}".`);
    return;
  }

  // Group results by project for display
  const byProject = new Map();
  for (const r of results) {
    const key = r.projectPath || 'unknown';
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(r);
  }

  console.log('');
  for (const [projectPath, projectResults] of byProject) {
    const projectName = projectPath.split('/').pop() || projectPath;
    console.log(c.bold(c.cyan(projectName)) + c.dim(` (${projectPath})`));

    for (const r of projectResults) {
      const idStr = c.dim(`[${r.sessionId}]`);
      const dateStr = c.dim(r.timestamp ? formatDate(r.timestamp) : '—');
      const roleStr = r.role === 'user' ? c.green(r.role) : c.magenta(r.role);
      const highlighted = highlightMatch(r.snippet, query);

      console.log(`  ${idStr} ${dateStr}  ${roleStr}`);
      console.log(`    ${highlighted}`);
    }
    console.log('');
  }

  console.log(c.dim(`Found ${results.length} matches across ${matchedProjectPaths.size} projects`));
}
