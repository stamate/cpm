import { readdir, stat, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';

import { getProjectsDir, getSessionsDir, getFileHistoryDir } from './paths.js';
import { decodeProjectPath } from './project-decoder.js';
import { getSessionBounds, getSessionSummary, countLines } from './jsonl-parser.js';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Check whether a process is still alive. */
function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Calculate total size of every file inside a directory (non-recursive for top-level entries). */
async function dirSize(dirPath) {
  let total = 0;
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = join(dirPath, entry.name);
      if (entry.isFile()) {
        const s = await stat(entryPath);
        total += s.size;
      }
    }
  } catch {
    // directory may not exist
  }
  return total;
}

/** Read sessions/*.json and return a Map<sessionId, runtimeInfo>. */
async function loadRuntimeSessions() {
  const map = new Map();
  const sessionsDir = getSessionsDir();
  let files;
  try {
    files = await readdir(sessionsDir);
  } catch {
    return map;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = await readFile(join(sessionsDir, file), 'utf8');
      const info = JSON.parse(raw);
      if (info.sessionId) {
        map.set(info.sessionId, info);
      }
    } catch {
      // skip corrupt files
    }
  }
  return map;
}

/** Generate a deterministic three-word slug from a UUID. */
function slugFromUuid(uuid) {
  const adjectives = [
    'amber', 'bold', 'calm', 'dark', 'eager', 'fair', 'glad', 'hazy',
    'idle', 'jade', 'keen', 'lush', 'mild', 'neat', 'opal', 'pale',
    'quick', 'rich', 'soft', 'tall', 'ultra', 'vast', 'warm', 'xenon',
    'young', 'zen', 'airy', 'blue', 'cool', 'deep', 'easy', 'fine',
  ];
  const nouns = [
    'arc', 'bay', 'cove', 'dale', 'edge', 'fern', 'glen', 'haze',
    'isle', 'jade', 'knot', 'lake', 'mesa', 'node', 'oasis', 'peak',
    'reef', 'star', 'tide', 'vale', 'wave', 'yarn', 'zone', 'beam',
    'cliff', 'dune', 'flare', 'gate', 'hill', 'inlet', 'jetty', 'ledge',
  ];
  const verbs = [
    'drifting', 'flowing', 'gliding', 'humming', 'jolting', 'leaping',
    'mending', 'nesting', 'pacing', 'racing', 'sailing', 'tracing',
    'veering', 'wading', 'arching', 'bending', 'carving', 'diving',
    'etching', 'forging', 'grazing', 'holding', 'inking', 'joining',
    'kicking', 'lifting', 'mixing', 'noting', 'opening', 'pulling',
    'resting', 'snacking',
  ];

  // Use first 12 hex chars of UUID for three indices
  const hex = uuid.replace(/-/g, '');
  const i0 = parseInt(hex.slice(0, 4), 16);
  const i1 = parseInt(hex.slice(4, 8), 16);
  const i2 = parseInt(hex.slice(8, 12), 16);

  const adj = adjectives[i0 % adjectives.length];
  const verb = verbs[i1 % verbs.length];
  const noun = nouns[i2 % nouns.length];

  return `${adj}-${verb}-${noun}`;
}

// ── Exports ────────────────────────────────────────────────────────────────────

/**
 * Discover all projects under ~/.claude/projects/.
 * Returns lightweight metadata (no full JSONL parsing).
 */
export async function discoverAllProjects() {
  const projectsDir = getProjectsDir();
  let entries;
  try {
    entries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const encodedName = entry.name;
    const projectDir = join(projectsDir, encodedName);
    const decodedPath = decodeProjectPath(encodedName);

    let children;
    try {
      children = await readdir(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const jsonlFiles = children.filter(
      (c) => c.isFile() && c.name.endsWith('.jsonl') && !c.name.startsWith('._'),
    );
    const subagentDirs = children.filter(
      (c) => c.isDirectory() && c.name !== '.git',
    );

    let totalSize = 0;
    let lastActive = null;

    for (const f of jsonlFiles) {
      try {
        const s = await stat(join(projectDir, f.name));
        totalSize += s.size;
        if (!lastActive || s.mtimeMs > lastActive.getTime()) {
          lastActive = new Date(s.mtimeMs);
        }
      } catch {
        // skip
      }
    }

    // Check for CLAUDE.md (project memory)
    const hasMemory = children.some(
      (c) => c.isFile() && c.name === 'CLAUDE.md',
    );

    results.push({
      encodedName,
      decodedPath,
      projectDir,
      sessionCount: jsonlFiles.length,
      subagentCount: subagentDirs.length,
      totalSize,
      lastActive,
      hasMemory,
    });
  }

  return results;
}

/**
 * Discover all sessions across all (or a specific) project.
 *
 * Uses getSessionBounds for fast first+last line reads instead of full parsing.
 */
export async function discoverAllSessions(options = {}) {
  const { project, sort = 'startedAt', reverse = false, limit, activeOnly } =
    options;

  const projectsDir = getProjectsDir();
  const fileHistoryDir = getFileHistoryDir();

  // Load runtime sessions for active-PID cross-referencing
  const runtimeMap = await loadRuntimeSessions();

  let projectDirs;
  if (project) {
    // Filter to a single project (match by encoded name or decoded path)
    const allProjects = await readdir(projectsDir, { withFileTypes: true });
    projectDirs = allProjects.filter((d) => {
      if (!d.isDirectory()) return false;
      const decoded = decodeProjectPath(d.name);
      return (
        d.name === project ||
        decoded === project ||
        d.name.includes(project) ||
        decoded.includes(project)
      );
    });
  } else {
    try {
      projectDirs = (await readdir(projectsDir, { withFileTypes: true })).filter(
        (d) => d.isDirectory(),
      );
    } catch {
      return [];
    }
  }

  const sessions = [];

  for (const projEntry of projectDirs) {
    const projectDir = join(projectsDir, projEntry.name);
    const projectEncoded = projEntry.name;
    const projectPath = decodeProjectPath(projectEncoded);

    let children;
    try {
      children = await readdir(projectDir);
    } catch {
      continue;
    }

    const jsonlFiles = children.filter((name) => name.endsWith('.jsonl') && !name.startsWith('._'));

    for (const file of jsonlFiles) {
      const sessionId = basename(file, '.jsonl');
      const jsonlPath = join(projectDir, file);

      // Fast metadata via first+last line + line count
      let bounds;
      let lineCount = 0;
      try {
        bounds = await getSessionBounds(jsonlPath);
        lineCount = await countLines(jsonlPath);
      } catch {
        continue; // skip corrupt/empty files
      }

      // Check for a matching session directory (subagents)
      const sessionDir = join(projectDir, sessionId);
      let subagentCount = 0;
      try {
        const subDir = join(sessionDir, 'subagents');
        const subFiles = await readdir(subDir);
        subagentCount = subFiles.filter((f) =>
          f.endsWith('.meta.json'),
        ).length;
      } catch {
        // no subagents dir
      }

      // Cross-reference runtime data
      const runtime = runtimeMap.get(sessionId);
      const pid = runtime?.pid ?? null;
      const isActive = pid !== null && isProcessAlive(pid);

      // Check file history
      let hasFileHistory = false;
      try {
        await stat(join(fileHistoryDir, sessionId));
        hasFileHistory = true;
      } catch {
        // no file history
      }

      const firstEntry = bounds.first;
      const lastEntry = bounds.last;

      // Extract timestamps from first/last JSONL entries
      const startTs = firstEntry?.timestamp || firstEntry?.createdAt || firstEntry?.created_at || firstEntry?.ts || null;
      const endTs = lastEntry?.timestamp || lastEntry?.createdAt || lastEntry?.created_at || lastEntry?.ts || null;
      const startedAt = startTs ? new Date(startTs) : null;
      const endedAt = endTs ? new Date(endTs) : null;
      const duration =
        startedAt && endedAt ? endedAt.getTime() - startedAt.getTime() : 0;

      sessions.push({
        sessionId,
        shortId: sessionId.slice(0, 8),
        projectEncoded,
        projectPath,
        jsonlPath,
        slug: slugFromUuid(sessionId),
        startedAt,
        endedAt,
        duration,
        messageCount: lineCount,
        gitBranch: firstEntry?.gitBranch ?? null,
        version: firstEntry?.version ?? null,
        model: firstEntry?.model ?? null,
        cwd: runtime?.cwd ?? firstEntry?.cwd ?? null,
        isActive,
        pid,
        subagentCount,
        hasFileHistory,
      });
    }
  }

  // Filter active-only
  const filtered = activeOnly ? sessions.filter((s) => s.isActive) : sessions;

  // Sort
  filtered.sort((a, b) => {
    let va = a[sort];
    let vb = b[sort];
    if (va instanceof Date) va = va?.getTime() ?? 0;
    if (vb instanceof Date) vb = vb?.getTime() ?? 0;
    if (typeof va === 'string') return reverse ? vb?.localeCompare(va) : va?.localeCompare(vb);
    return reverse ? (vb ?? 0) - (va ?? 0) : (va ?? 0) - (vb ?? 0);
  });

  // Limit
  if (limit && limit > 0) {
    return filtered.slice(0, limit);
  }

  return filtered;
}

/**
 * Find a session by UUID prefix. Throws if ambiguous or not found.
 */
export async function findSessionById(prefix) {
  const allSessions = await discoverAllSessions();
  const matches = allSessions.filter((s) => s.sessionId.startsWith(prefix));

  if (matches.length === 0) {
    throw new Error(`No session found matching prefix "${prefix}"`);
  }
  if (matches.length > 1) {
    const ids = matches.map((s) => s.shortId).join(', ');
    throw new Error(
      `Ambiguous prefix "${prefix}" matches ${matches.length} sessions: ${ids}`,
    );
  }

  const session = matches[0];
  return {
    session,
    jsonlPath: session.jsonlPath,
    projectDir: join(getProjectsDir(), session.projectEncoded),
  };
}

/**
 * Return all currently active sessions (PID still alive).
 * Reads sessions/*.json and cross-references with live PIDs.
 */
export async function getActiveSessions() {
  const sessionsDir = getSessionsDir();
  let files;
  try {
    files = await readdir(sessionsDir);
  } catch {
    return [];
  }

  const active = [];

  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = await readFile(join(sessionsDir, file), 'utf8');
      const info = JSON.parse(raw);
      if (info.pid && isProcessAlive(info.pid)) {
        active.push({
          pid: info.pid,
          sessionId: info.sessionId,
          cwd: info.cwd,
          startedAt: info.startedAt ? new Date(info.startedAt) : null,
        });
      }
    } catch {
      // skip
    }
  }

  return active;
}

/**
 * Get subagent info for a session directory.
 *
 * Reads <sessionDir>/subagents/*.meta.json for agent metadata.
 */
export async function getSubagentInfo(sessionDir) {
  const subagentsDir = join(sessionDir, 'subagents');
  let files;
  try {
    files = await readdir(subagentsDir);
  } catch {
    return [];
  }

  const agents = [];

  for (const file of files) {
    if (!file.endsWith('.meta.json')) continue;

    const agentId = basename(file, '.meta.json');
    const jsonlPath = join(subagentsDir, `${agentId}.jsonl`);

    let agentType = 'unknown';
    try {
      const raw = await readFile(join(subagentsDir, file), 'utf8');
      const meta = JSON.parse(raw);
      agentType = meta.agentType ?? 'unknown';
    } catch {
      // skip
    }

    agents.push({
      agentId,
      agentType,
      jsonlPath,
    });
  }

  return agents;
}
