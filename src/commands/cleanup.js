import { discoverAllProjects, discoverAllSessions, getSubagentInfo } from '../lib/discovery.js';
import { getSessionBounds } from '../lib/jsonl-parser.js';
import { getFileHistoryDir, getSessionEnvDir, getDebugDir } from '../lib/paths.js';
import { colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';
import { formatDuration, formatRelative } from '../lib/time-utils.js';
import fs from 'node:fs/promises';
import path from 'node:path';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Format bytes to human-readable size string. */
function formatSize(bytes) {
  if (bytes == null || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const value = bytes / Math.pow(k, i);
  return i === 0 ? `${bytes} B` : `${value.toFixed(1)} ${units[i]}`;
}

/** Recursively calculate total size of a directory. */
async function totalDirSize(dirPath) {
  let total = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await totalDirSize(full);
      } else if (entry.isFile()) {
        const s = await fs.stat(full);
        total += s.size;
      }
    }
  } catch {
    // directory may not exist
  }
  return total;
}

/** Check whether a directory is empty (no files, or only empty subdirs). */
async function isDirEmpty(dirPath) {
  try {
    const entries = await fs.readdir(dirPath);
    return entries.length === 0;
  } catch {
    return true;
  }
}

/** Check whether a path exists. */
async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** UUID-like pattern: 8-4-4-4-12 hex characters. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Detect whether a session JSONL is "stale" — has no real user/assistant messages.
 *
 * Reads the first ~100 lines looking for type: "human"/"user" or "assistant" entries.
 * If none are found, the session is considered stale (only progress/system entries).
 */
async function isSessionStale(jsonlPath) {
  try {
    const { createReadStream } = await import('node:fs');
    const { createInterface } = await import('node:readline');

    const stream = createReadStream(jsonlPath, { encoding: 'utf-8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });

    let lineCount = 0;
    let hasUserOrAssistant = false;

    for await (const line of rl) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      lineCount++;

      try {
        const entry = JSON.parse(trimmed);
        const type = entry.type;
        if (
          type === 'human' ||
          type === 'user' ||
          type === 'assistant'
        ) {
          hasUserOrAssistant = true;
          rl.close();
          stream.destroy();
          break;
        }
      } catch {
        // skip corrupt lines
      }

      // Only scan first 100 lines to stay fast
      if (lineCount >= 100) break;
    }

    return !hasUserOrAssistant;
  } catch {
    // If we can't read the file, consider it stale
    return true;
  }
}

/**
 * Shorten a path for display by replacing the Claude home prefix with ~/.claude/.
 */
function shortenPath(fullPath) {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (fullPath.startsWith(home)) {
    return '~' + fullPath.slice(home.length);
  }
  return fullPath;
}

// ── Main cleanup command ─────────────────────────────────────────────────────

export async function cleanupCommand(options) {
  const findStale = !!options.stale;
  const olderThanDays = options.olderThan ? parseInt(options.olderThan, 10) : null;
  const findOrphans = !!options.orphanDirs;
  const findEmpty = !!options.emptyDirs;
  const force = !!options.force;

  // Default: if no specific filters given, run all checks
  const runAll = !findStale && olderThanDays == null && !findOrphans && !findEmpty;

  // Stale/old sessions grouped by project
  const staleByProject = new Map();
  const oldByProject = new Map();
  const orphanDirs = [];
  const emptyDirs = [];

  let totalReclaimable = 0;

  // ── Discover sessions for stale / old checks ──────────────────────────

  if (runAll || findStale || olderThanDays != null) {
    const sessions = await discoverAllSessions({ sort: 'startedAt', reverse: true });

    for (const session of sessions) {
      const projectKey = session.projectPath || 'unknown';

      // Stale check
      if (runAll || findStale) {
        const stale = await isSessionStale(session.jsonlPath);
        if (stale) {
          // Calculate size of just this session's JSONL file + its subdirectory
          let size = 0;
          try {
            const jsonlStat = await fs.stat(session.jsonlPath);
            size += jsonlStat.size;
          } catch { /* file may not exist */ }
          const sessionDir = path.join(
            path.dirname(session.jsonlPath),
            path.basename(session.jsonlPath, '.jsonl'),
          );
          if (await exists(sessionDir)) {
            size += await totalDirSize(sessionDir);
          }
          const entry = {
            shortId: session.shortId,
            projectPath: session.projectPath,
            jsonlPath: session.jsonlPath,
            startedAt: session.startedAt,
            size,
          };

          if (!staleByProject.has(projectKey)) staleByProject.set(projectKey, []);
          staleByProject.get(projectKey).push(entry);
          totalReclaimable += size;
        }
      }

      // Old check
      if (olderThanDays != null || runAll) {
        const threshold = olderThanDays ?? 30;
        const cutoff = Date.now() - threshold * 24 * 60 * 60 * 1000;
        if (session.startedAt && session.startedAt.getTime() < cutoff) {
          // Don't double-count sessions already marked stale
          const alreadyStale = staleByProject.has(projectKey) &&
            staleByProject.get(projectKey).some((s) => s.shortId === session.shortId);
          if (!alreadyStale) {
            const daysAgo = Math.floor(
              (Date.now() - session.startedAt.getTime()) / (24 * 60 * 60 * 1000),
            );
            const entry = {
              shortId: session.shortId,
              projectPath: session.projectPath,
              jsonlPath: session.jsonlPath,
              startedAt: session.startedAt,
              daysAgo,
            };

            if (!oldByProject.has(projectKey)) oldByProject.set(projectKey, []);
            oldByProject.get(projectKey).push(entry);
          }
        }
      }
    }
  }

  // ── Orphan directory detection ─────────────────────────────────────────

  if (runAll || findOrphans) {
    const projects = await discoverAllProjects();

    for (const project of projects) {
      let children;
      try {
        children = await fs.readdir(project.projectDir, { withFileTypes: true });
      } catch {
        continue;
      }

      // Get set of JSONL session IDs (filename without .jsonl)
      const jsonlSessionIds = new Set(
        children
          .filter((c) => c.isFile() && c.name.endsWith('.jsonl'))
          .map((c) => path.basename(c.name, '.jsonl')),
      );

      // Find subdirectories that look like session UUIDs but have no matching JSONL
      for (const child of children) {
        if (!child.isDirectory()) continue;
        if (!UUID_RE.test(child.name)) continue;

        if (!jsonlSessionIds.has(child.name)) {
          const fullPath = path.join(project.projectDir, child.name);
          const size = await totalDirSize(fullPath);
          orphanDirs.push({
            path: fullPath,
            displayPath: shortenPath(fullPath),
            projectPath: project.decodedPath || project.encodedName,
            size,
          });
          totalReclaimable += size;
        }
      }
    }
  }

  // ── Empty directory detection ──────────────────────────────────────────

  if (runAll || findEmpty) {
    // Check session-env directories
    const sessionEnvDir = getSessionEnvDir();
    if (await exists(sessionEnvDir)) {
      try {
        const entries = await fs.readdir(sessionEnvDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const fullPath = path.join(sessionEnvDir, entry.name);
          if (await isDirEmpty(fullPath)) {
            emptyDirs.push({
              path: fullPath,
              displayPath: shortenPath(fullPath),
            });
          }
        }
      } catch {
        // skip
      }
    }

    // Check file-history directories
    const fileHistoryDir = getFileHistoryDir();
    if (await exists(fileHistoryDir)) {
      try {
        const entries = await fs.readdir(fileHistoryDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const fullPath = path.join(fileHistoryDir, entry.name);
          if (await isDirEmpty(fullPath)) {
            emptyDirs.push({
              path: fullPath,
              displayPath: shortenPath(fullPath),
            });
          }
        }
      } catch {
        // skip
      }
    }

    // Check debug directories
    const debugDir = getDebugDir();
    if (await exists(debugDir)) {
      try {
        const entries = await fs.readdir(debugDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const fullPath = path.join(debugDir, entry.name);
          if (await isDirEmpty(fullPath)) {
            emptyDirs.push({
              path: fullPath,
              displayPath: shortenPath(fullPath),
            });
          }
        }
      } catch {
        // skip
      }
    }
  }

  // ── Flatten for counting / JSON ────────────────────────────────────────

  const allStaleSessions = [...staleByProject.values()].flat();
  const allOldSessions = [...oldByProject.values()].flat();

  // ── Display results ────────────────────────────────────────────────────

  const hasFindings =
    allStaleSessions.length > 0 ||
    allOldSessions.length > 0 ||
    orphanDirs.length > 0 ||
    emptyDirs.length > 0;

  if (options.json) {
    console.log(formatJson({
      staleSessions: allStaleSessions.map(s => ({ shortId: s.shortId, projectPath: s.projectPath, size: s.size })),
      orphanDirs: orphanDirs.map(d => ({ path: d.path, projectPath: d.projectPath, size: d.size })),
      oldSessions: allOldSessions.map(s => ({ shortId: s.shortId, projectPath: s.projectPath, daysAgo: s.daysAgo })),
      emptyDirs: emptyDirs.map(d => ({ path: d.path })),
      totalReclaimable,
    }));
    return;
  }

  if (!hasFindings) {
    console.log('');
    console.log(c.green('No cleanup needed — everything looks clean.'));
    console.log('');
    return;
  }

  if (!force) {
    console.log('');
    console.log(c.bold('Cleanup Analysis (dry-run):'));
    console.log('');
  }

  // ── Stale sessions (grouped by project) ────────────────────────────

  if (allStaleSessions.length > 0) {
    if (!force) {
      console.log(c.yellow('Stale Data (sessions with no user/assistant messages):'));
      for (const [projectPath, sessions] of staleByProject) {
        const projectName = projectPath.split('/').pop() || projectPath;
        console.log(`  ${c.bold(projectName)} has ${sessions.length} stale session${sessions.length !== 1 ? 's' : ''}`);
        for (const s of sessions) {
          const created = s.startedAt ? `created ${s.startedAt.toISOString().slice(0, 10)}` : '';
          console.log(
            `    ${c.cyan(`[${s.shortId}]`)} 0 messages  ${created}`,
          );
        }
      }
      console.log('');
    }
  }

  // ── Orphan directories (grouped by project) ───────────────────────

  if (orphanDirs.length > 0) {
    if (!force) {
      console.log(c.yellow('Orphan Directories (no matching JSONL):'));
      // Group by project
      const orphansByProject = new Map();
      for (const d of orphanDirs) {
        const key = d.projectPath || 'unknown';
        if (!orphansByProject.has(key)) orphansByProject.set(key, []);
        orphansByProject.get(key).push(d);
      }
      for (const [projectPath, dirs] of orphansByProject) {
        const projectName = projectPath.split('/').pop() || projectPath;
        console.log(`  ${c.bold(projectName)} has ${dirs.length} orphan dir${dirs.length !== 1 ? 's' : ''}`);
        for (const d of dirs) {
          console.log(`    ${d.displayPath} (${formatSize(d.size)})`);
        }
      }
      console.log('');
    }
  }

  // ── Old sessions (grouped by project) ──────────────────────────────

  if (allOldSessions.length > 0) {
    if (!force) {
      const threshold = olderThanDays ?? 30;
      console.log(c.yellow(`Old Data (sessions older than ${threshold} days):`));
      for (const [projectPath, sessions] of oldByProject) {
        const projectName = projectPath.split('/').pop() || projectPath;
        console.log(`  ${c.bold(projectName)} has ${sessions.length} old session${sessions.length !== 1 ? 's' : ''}`);
        for (const s of sessions) {
          console.log(
            `    ${c.cyan(`[${s.shortId}]`)} ${s.daysAgo} days ago`,
          );
        }
      }
      console.log('');
    }
  }

  // ── Empty directories ───────────────────────────────────────────────

  if (emptyDirs.length > 0) {
    if (!force) {
      console.log(c.yellow('Empty Directories:'));
      for (const d of emptyDirs) {
        console.log(`  ${d.displayPath} (empty)`);
      }
      console.log('');
    }
  }

  // ── Summary ─────────────────────────────────────────────────────────

  if (!force) {
    const parts = [];
    if (allStaleSessions.length > 0) {
      const projectCount = staleByProject.size;
      parts.push(`${allStaleSessions.length} stale sessions across ${projectCount} project${projectCount !== 1 ? 's' : ''}`);
    }
    if (orphanDirs.length > 0) parts.push(`${orphanDirs.length} orphan dirs`);
    if (allOldSessions.length > 0) {
      const projectCount = oldByProject.size;
      parts.push(`${allOldSessions.length} old sessions across ${projectCount} project${projectCount !== 1 ? 's' : ''}`);
    }
    if (emptyDirs.length > 0) parts.push(`${emptyDirs.length} empty dirs`);

    console.log(c.bold('Summary: ') + parts.join(', '));
    console.log(`         Reclaimable space: ~${formatSize(totalReclaimable)}`);
    console.log('');
    console.log(c.red('Run with --force to delete. This cannot be undone!'));
    console.log('');
    return;
  }

  // ── Actually delete (--force) ──────────────────────────────────────

  console.log('');
  console.log(c.bold('Cleanup Results:'));

  let removedStaleSize = 0;
  let removedOrphanSize = 0;
  let removedEmptyCount = 0;

  // Remove stale sessions
  if (allStaleSessions.length > 0) {
    for (const s of allStaleSessions) {
      try {
        // Remove the JSONL file
        await fs.rm(s.jsonlPath, { force: true });
        removedStaleSize += s.size;

        // Remove the session subdirectory if it exists
        const sessionDir = path.join(
          path.dirname(s.jsonlPath),
          path.basename(s.jsonlPath, '.jsonl'),
        );
        if (await exists(sessionDir)) {
          await fs.rm(sessionDir, { recursive: true, force: true });
        }
      } catch {
        // skip errors during cleanup
      }
    }
    console.log(`  Removed ${allStaleSessions.length} stale sessions (${formatSize(removedStaleSize)})`);
  }

  // Remove orphan directories
  if (orphanDirs.length > 0) {
    for (const d of orphanDirs) {
      try {
        await fs.rm(d.path, { recursive: true, force: true });
        removedOrphanSize += d.size;
      } catch {
        // skip errors
      }
    }
    console.log(`  Removed ${orphanDirs.length} orphan directories (${formatSize(removedOrphanSize)})`);
  }

  // Remove old sessions (only if explicitly requested, not in runAll mode)
  if (allOldSessions.length > 0 && olderThanDays != null) {
    let removedOldSize = 0;
    for (const s of allOldSessions) {
      try {
        await fs.rm(s.jsonlPath, { force: true });
        const sessionDir = path.join(
          path.dirname(s.jsonlPath),
          path.basename(s.jsonlPath, '.jsonl'),
        );
        if (await exists(sessionDir)) {
          const size = await totalDirSize(sessionDir);
          await fs.rm(sessionDir, { recursive: true, force: true });
          removedOldSize += size;
        }
      } catch {
        // skip errors
      }
    }
    console.log(`  Removed ${allOldSessions.length} old sessions (${formatSize(removedOldSize)})`);
  }

  // Remove empty directories
  if (emptyDirs.length > 0) {
    for (const d of emptyDirs) {
      try {
        await fs.rmdir(d.path);
        removedEmptyCount++;
      } catch {
        // might not be empty anymore or already removed
      }
    }
    console.log(`  Removed ${removedEmptyCount} empty directories`);
  }

  const totalReclaimed = removedStaleSize + removedOrphanSize;
  console.log(`  Total reclaimed: ${formatSize(totalReclaimed)}`);
  console.log('');
}
