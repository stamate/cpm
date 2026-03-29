import { discoverAllProjects, discoverAllSessions } from '../lib/discovery.js';
import {
  getClaudeHome, getProjectsDir, getSessionsDir, getHistoryPath,
  getStatsCache, getFileHistoryDir, getDebugDir, getTodosDir,
  getPluginsDir, getSkillsDir, getHooksDir, getClaudeMdPath,
  getSettingsLocalPath, getSettingsPath, getMcpAuthCachePath,
  getPlansDir, getTasksDir,
} from '../lib/paths.js';
import { encodeProjectPath, decodeProjectPath } from '../lib/project-decoder.js';
import { colors as c } from '../lib/formatters/table.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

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

/** Get file size or 0 if it does not exist. */
async function fileSize(filePath) {
  try {
    const s = await fs.stat(filePath);
    return s.size;
  } catch {
    return 0;
  }
}

/** Check whether a path exists (file or directory). */
async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect API keys required by MCP servers and plugins.
 * Scans settings.json mcpServers and plugin .mcp.json files for ${VAR} patterns.
 * Returns array of { name, source, isSet } sorted by name.
 */
async function detectRequiredApiKeys(pluginsDir, settingsPath) {
  const ENV_VAR_RE = /\$\{([A-Z][A-Z0-9_]*)\}/g;
  const found = new Map(); // name -> Set of sources

  function extract(text, source) {
    for (const match of text.matchAll(ENV_VAR_RE)) {
      const name = match[1];
      if (!found.has(name)) found.set(name, new Set());
      found.get(name).add(source);
    }
  }

  // 1. Scan global settings.json for mcpServers
  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    extract(raw, 'settings.json');
  } catch { /* skip */ }

  // 2. Scan plugin .mcp.json files
  try {
    const cacheDir = path.join(pluginsDir, 'cache');
    const marketplaces = await fs.readdir(cacheDir);
    for (const mkt of marketplaces) {
      const mktDir = path.join(cacheDir, mkt);
      // Walk up to 3 levels to find .mcp.json
      const walk = async (dir, depth) => {
        if (depth > 3) return;
        try {
          const entries = await fs.readdir(dir, { withFileTypes: true });
          for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isFile() && e.name === '.mcp.json') {
              try {
                const raw = await fs.readFile(full, 'utf8');
                extract(raw, `plugin:${mkt}`);
              } catch { /* skip */ }
            } else if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') {
              await walk(full, depth + 1);
            }
          }
        } catch { /* skip */ }
      };
      await walk(mktDir, 0);
    }
  } catch { /* skip */ }

  // 3. Also check well-known keys that Claude ecosystem commonly uses
  const wellKnown = [
    'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY',
    'OPENROUTER_API_KEY', 'PERPLEXITY_API_KEY',
  ];
  for (const name of wellKnown) {
    if (process.env[name] && !found.has(name)) {
      found.set(name, new Set(['environment']));
    }
  }

  // Build result
  return Array.from(found.entries())
    .map(([name, sources]) => ({
      name,
      sources: Array.from(sources),
      isSet: !!process.env[name],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Print the API key notice block.
 */
function printApiKeyNotice(keys) {
  if (keys.length === 0) return;

  console.log(c.bold('Required API keys for this export:'));
  console.log(c.dim('  Add these to your shell profile on the new host:'));
  console.log('');
  for (const key of keys) {
    const status = key.isSet ? c.green('(currently set)') : c.yellow('(not set)');
    console.log(`  export ${key.name}=""  ${status}`);
  }
  console.log('');
}

/** Recursively copy a directory. */
async function copyDir(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

/** Today's date as YYYY-MM-DD. */
function todayStamp() {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// ── Main export command ──────────────────────────────────────────────────────

export async function exportCommand(options) {
  const claudeHome = getClaudeHome();
  const projectsDir = getProjectsDir();
  const sessionsDir = getSessionsDir();
  const historyPath = getHistoryPath();
  const statsCachePath = getStatsCache();
  const fileHistoryDir = getFileHistoryDir();
  const debugDir = getDebugDir();
  const todosDir = getTodosDir();
  const settingsPath = getSettingsPath();
  const settingsLocalPath = getSettingsLocalPath();
  const claudeMdPath = getClaudeMdPath();
  const mcpAuthCachePath = getMcpAuthCachePath();
  const pluginsDir = getPluginsDir();
  const skillsDir = getSkillsDir();
  const hooksDir = getHooksDir();
  const plansDir = getPlansDir();
  const tasksDir = getTasksDir();

  const outputPath = options.output || `cpm-export-${todayStamp()}.tar.gz`;
  const includeFileHistory = !!options.includeFileHistory;
  const includeDebug = !!options.includeDebug;
  const includePluginCache = !!options.includePluginCache;
  const dryRun = !!options.dryRun;
  const filterProject = options.project || null;

  // ── Discover what to export ────────────────────────────────────────────

  let projects = await discoverAllProjects();
  let projectDirNames = new Set(projects.map((p) => p.encodedName));

  // Filter by project if requested
  if (filterProject) {
    projects = projects.filter((p) => {
      return (
        p.encodedName === filterProject ||
        p.decodedPath === filterProject ||
        p.encodedName.includes(filterProject) ||
        (p.decodedPath && p.decodedPath.includes(filterProject))
      );
    });
    projectDirNames = new Set(projects.map((p) => p.encodedName));
  }

  // Count totals
  const totalProjects = projects.length;
  let totalSessions = 0;
  let totalSubagents = 0;
  let totalProjectsSize = 0;

  for (const p of projects) {
    totalSessions += p.sessionCount;
    totalSubagents += p.subagentCount;
    totalProjectsSize += p.totalSize;
  }

  // Count history entries
  let historyEntries = 0;
  let historySize = 0;
  if (await exists(historyPath)) {
    historySize = await fileSize(historyPath);
    try {
      const content = await fs.readFile(historyPath, 'utf8');
      historyEntries = content.trim().split('\n').filter((l) => l.trim()).length;
    } catch {
      // skip
    }
  }

  // Sessions dir size
  const sessionsDirSize = await totalDirSize(sessionsDir);

  // File history size
  const fileHistorySize = includeFileHistory ? await totalDirSize(fileHistoryDir) : 0;
  const fileHistoryAvailableSize = await totalDirSize(fileHistoryDir);

  // Debug size
  const debugSize = includeDebug ? await totalDirSize(debugDir) : 0;
  const debugAvailableSize = await totalDirSize(debugDir);

  // Todos size
  const todosSize = await totalDirSize(todosDir);

  // Settings size
  const settingsSize = await fileSize(settingsPath);
  const settingsLocalSize = await fileSize(settingsLocalPath);

  // CLAUDE.md size
  const claudeMdSize = await fileSize(claudeMdPath);

  // MCP auth cache size
  const mcpAuthCacheSize = await fileSize(mcpAuthCachePath);

  // Plugins — count installed plugins (config files only)
  let pluginCount = 0;
  const pluginConfigFiles = ['config.json', 'installed_plugins.json', 'known_marketplaces.json', 'blocklist.json'];
  let pluginConfigSize = 0;
  for (const f of pluginConfigFiles) {
    const s = await fileSize(path.join(pluginsDir, f));
    if (s > 0) pluginConfigSize += s;
  }
  try {
    const raw = await fs.readFile(path.join(pluginsDir, 'installed_plugins.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      pluginCount = parsed.length;
    } else if (parsed && typeof parsed === 'object' && parsed.plugins) {
      // v2 format: { version: 2, plugins: { "name@marketplace": [...] } }
      pluginCount = Object.keys(parsed.plugins).length;
    }
  } catch {
    // no installed plugins
  }

  // Plugin cache size (cache/ + marketplaces/)
  const pluginCacheSize =
    (await totalDirSize(path.join(pluginsDir, 'cache'))) +
    (await totalDirSize(path.join(pluginsDir, 'marketplaces')));

  // Skills
  const skillsSize = await totalDirSize(skillsDir);
  let skillCount = 0;
  try {
    const entries = await fs.readdir(skillsDir, { withFileTypes: true });
    skillCount = entries.filter((e) => e.isDirectory() || e.isFile()).length;
  } catch {
    // no skills dir
  }

  // Hooks
  const hooksSize = await totalDirSize(hooksDir);
  let hookCount = 0;
  try {
    const entries = await fs.readdir(hooksDir, { withFileTypes: true });
    hookCount = entries.filter((e) => e.isDirectory() || e.isFile()).length;
  } catch {
    // no hooks dir
  }

  // Plans
  const plansSize = await totalDirSize(plansDir);
  let planCount = 0;
  try {
    const entries = await fs.readdir(plansDir);
    planCount = entries.length;
  } catch {
    // no plans dir
  }

  // Tasks
  const tasksSize = await totalDirSize(tasksDir);
  let taskCount = 0;
  try {
    const entries = await fs.readdir(tasksDir);
    taskCount = entries.length;
  } catch {
    // no tasks dir
  }

  // Count sessions dir files
  let sessionsFileCount = 0;
  try {
    const files = await fs.readdir(sessionsDir);
    sessionsFileCount = files.filter((f) => f.endsWith('.json')).length;
  } catch {
    // skip
  }

  // Build path mappings
  const pathMappings = {};
  for (const p of projects) {
    if (p.decodedPath) {
      pathMappings[p.decodedPath] = p.encodedName;
    }
  }

  // Estimate total export size
  const totalDataSize =
    totalProjectsSize +
    sessionsDirSize +
    historySize +
    (await fileSize(statsCachePath)) +
    todosSize +
    settingsSize +
    settingsLocalSize +
    claudeMdSize +
    mcpAuthCacheSize +
    pluginConfigSize +
    (includePluginCache ? pluginCacheSize : 0) +
    skillsSize +
    hooksSize +
    plansSize +
    tasksSize +
    fileHistorySize +
    debugSize;

  // Compressed estimate (~25% of raw for JSONL)
  // JSONL compresses well (~25%) but tool-results and plugin data less so (~70%)
  const estimatedArchiveSize = Math.round(totalDataSize * 0.6);

  // ── Dry-run output ─────────────────────────────────────────────────────

  if (dryRun) {
    const settingsDesc = [
      settingsSize > 0 ? 'settings.json' : null,
      settingsLocalSize > 0 ? 'settings.local.json' : null,
    ].filter(Boolean).join(' + ') || 'none';

    console.log('');
    console.log(c.bold('Export Preview:'));
    console.log(`  Projects:        ${totalProjects} (${formatSize(totalProjectsSize)})`);
    console.log(`  Sessions:        ${sessionsFileCount} runtime files`);
    console.log(`  History:         ${historyEntries} entries (${formatSize(historySize)})`);
    console.log(`  Settings:        ${settingsDesc}`);
    console.log(`  CLAUDE.md:       ${claudeMdSize > 0 ? formatSize(claudeMdSize) : '[not found]'}`);
    console.log(`  Plugins:         ${pluginCount} installed (config only)`);
    console.log(`  Skills:          ${skillCount > 0 ? `${skillCount} custom skills (${formatSize(skillsSize)})` : '[none]'}`);
    console.log(`  Hooks:           ${hookCount > 0 ? `${hookCount} hook scripts` : '[none]'}`);
    console.log(`  Plans:           ${planCount > 0 ? `${planCount} plan files` : '[none]'}`);
    console.log(`  Tasks:           ${taskCount > 0 ? `${taskCount} task files` : '[none]'}`);
    console.log(
      `  Plugin Cache:    ${includePluginCache ? formatSize(pluginCacheSize) : `[not included]${pluginCacheSize > 0 ? ` (${formatSize(pluginCacheSize)})` : ''} — use --include-plugin-cache`}`,
    );
    console.log(
      `  File History:    ${includeFileHistory ? formatSize(fileHistoryAvailableSize) : `[not included]${fileHistoryAvailableSize > 0 ? ` (${formatSize(fileHistoryAvailableSize)})` : ''}`}`,
    );
    console.log(
      `  Debug Logs:      ${includeDebug ? formatSize(debugAvailableSize) : `[not included]${debugAvailableSize > 0 ? ` (${formatSize(debugAvailableSize)})` : ''}`}`,
    );
    console.log('');
    console.log(`  Estimated archive size: ~${formatSize(estimatedArchiveSize)}`);
    console.log(`  Output: ${outputPath}`);
    console.log('');

    const requiredKeys = await detectRequiredApiKeys(pluginsDir, settingsPath);
    printApiKeyNotice(requiredKeys);
    return;
  }

  // ── Create staging directory and copy data ─────────────────────────────

  const stagingDir = path.join(os.tmpdir(), `cpm-export-${Date.now()}`);
  await fs.mkdir(stagingDir, { recursive: true });

  try {
    console.log('');
    console.log('Exporting Claude Code projects...');

    // ── Projects ───────────────────────────────────────────────────────

    process.stdout.write('  Copying projects... ');
    const stagingProjectsDir = path.join(stagingDir, 'projects');
    await fs.mkdir(stagingProjectsDir, { recursive: true });

    let copiedProjects = 0;
    for (const p of projects) {
      const srcDir = path.join(projectsDir, p.encodedName);
      const destDir = path.join(stagingProjectsDir, p.encodedName);
      await copyDir(srcDir, destDir);
      copiedProjects++;
    }
    console.log(`done (${copiedProjects} projects)`);

    // ── Sessions (runtime JSON) ────────────────────────────────────────

    process.stdout.write('  Copying session data... ');
    const stagingSessions = path.join(stagingDir, 'sessions');
    await fs.mkdir(stagingSessions, { recursive: true });
    let copiedSessionFiles = 0;

    try {
      const sessionFiles = await fs.readdir(sessionsDir);
      for (const file of sessionFiles) {
        if (!file.endsWith('.json')) continue;

        await fs.copyFile(
          path.join(sessionsDir, file),
          path.join(stagingSessions, file),
        );
        copiedSessionFiles++;
      }
    } catch {
      // sessions dir may not exist
    }
    console.log(`done (${copiedSessionFiles} files)`);

    // ── History ────────────────────────────────────────────────────────

    process.stdout.write('  Copying history... ');
    if (await exists(historyPath)) {
      await fs.copyFile(historyPath, path.join(stagingDir, 'history.jsonl'));
      console.log('done');
    } else {
      console.log('skipped (not found)');
    }

    // ── Stats cache ────────────────────────────────────────────────────

    if (await exists(statsCachePath)) {
      await fs.copyFile(statsCachePath, path.join(stagingDir, 'statsCache.json'));
    }

    // ── Todos ──────────────────────────────────────────────────────────

    if (await exists(todosDir)) {
      await copyDir(todosDir, path.join(stagingDir, 'todos'));
    }

    // ── Settings ───────────────────────────────────────────────────────

    if (await exists(settingsPath)) {
      await fs.copyFile(settingsPath, path.join(stagingDir, 'settings.json'));
    }

    // ── Settings local ────────────────────────────────────────────────

    if (await exists(settingsLocalPath)) {
      await fs.copyFile(settingsLocalPath, path.join(stagingDir, 'settings.local.json'));
    }

    // ── CLAUDE.md ─────────────────────────────────────────────────────

    if (await exists(claudeMdPath)) {
      await fs.copyFile(claudeMdPath, path.join(stagingDir, 'CLAUDE.md'));
    }

    // ── MCP auth cache ────────────────────────────────────────────────

    if (await exists(mcpAuthCachePath)) {
      await fs.copyFile(mcpAuthCachePath, path.join(stagingDir, 'mcp-needs-auth-cache.json'));
    }

    // ── Plugins (config files only, unless --include-plugin-cache) ────

    process.stdout.write('  Copying plugin configs... ');
    let copiedPluginConfigs = 0;
    if (await exists(pluginsDir)) {
      const stagingPluginsDir = path.join(stagingDir, 'plugins');
      await fs.mkdir(stagingPluginsDir, { recursive: true });

      for (const configFile of pluginConfigFiles) {
        const srcFile = path.join(pluginsDir, configFile);
        if (await exists(srcFile)) {
          await fs.copyFile(srcFile, path.join(stagingPluginsDir, configFile));
          copiedPluginConfigs++;
        }
      }

      if (includePluginCache) {
        const cacheDir = path.join(pluginsDir, 'cache');
        const marketplacesDir = path.join(pluginsDir, 'marketplaces');
        if (await exists(cacheDir)) {
          await copyDir(cacheDir, path.join(stagingPluginsDir, 'cache'));
        }
        if (await exists(marketplacesDir)) {
          await copyDir(marketplacesDir, path.join(stagingPluginsDir, 'marketplaces'));
        }
      }
    }
    console.log(`done (${copiedPluginConfigs} config files${includePluginCache ? ' + cache' : ''})`);

    // ── Skills ────────────────────────────────────────────────────────

    if (await exists(skillsDir)) {
      process.stdout.write('  Copying skills... ');
      await copyDir(skillsDir, path.join(stagingDir, 'skills'));
      console.log(`done (${skillCount} items)`);
    }

    // ── Hooks ─────────────────────────────────────────────────────────

    if (await exists(hooksDir)) {
      process.stdout.write('  Copying hooks... ');
      await copyDir(hooksDir, path.join(stagingDir, 'hooks'));
      console.log(`done (${hookCount} scripts)`);
    }

    // ── Plans ─────────────────────────────────────────────────────────

    if (await exists(plansDir)) {
      process.stdout.write('  Copying plans... ');
      await copyDir(plansDir, path.join(stagingDir, 'plans'));
      console.log(`done (${planCount} files)`);
    }

    // ── Tasks ─────────────────────────────────────────────────────────

    if (await exists(tasksDir)) {
      process.stdout.write('  Copying tasks... ');
      await copyDir(tasksDir, path.join(stagingDir, 'tasks'));
      console.log(`done (${taskCount} files)`);
    }

    // ── Optional: file history ─────────────────────────────────────────

    if (includeFileHistory && (await exists(fileHistoryDir))) {
      process.stdout.write('  Copying file history... ');
      await copyDir(fileHistoryDir, path.join(stagingDir, 'fileHistory'));
      console.log('done');
    }

    // ── Optional: debug logs ───────────────────────────────────────────

    if (includeDebug && (await exists(debugDir))) {
      process.stdout.write('  Copying debug logs... ');
      await copyDir(debugDir, path.join(stagingDir, 'debug'));
      console.log('done');
    }

    // ── Write manifest ─────────────────────────────────────────────────

    const manifest = {
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      exportedFrom: {
        hostname: os.hostname(),
        username: os.userInfo().username,
        homedir: os.homedir(),
        claudeHome: getClaudeHome(),
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        cpmVersion: '1.0.0',
      },
      contents: {
        projects: copiedProjects,
        sessions: copiedSessionFiles,
        subagents: totalSubagents,
        historyEntries,
        plugins: pluginCount,
        skills: skillCount,
        hooks: hookCount > 0,
        claudeMd: claudeMdSize > 0,
        settingsLocal: settingsLocalSize > 0,
        plans: planCount,
        tasks: taskCount,
        pluginCacheIncluded: includePluginCache,
        fileHistoryIncluded: includeFileHistory,
        debugIncluded: includeDebug,
        totalSizeBytes: totalDataSize,
      },
      pathMappings,
    };

    await fs.writeFile(
      path.join(stagingDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
    );

    // ── Create tar.gz archive ──────────────────────────────────────────

    process.stdout.write('  Creating archive... ');
    const absOutput = path.resolve(outputPath);
    execSync(`tar czf "${absOutput}" -C "${stagingDir}" .`, {
      stdio: 'pipe',
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });

    const archiveStat = await fs.stat(absOutput);
    console.log('done');

    console.log('');
    console.log(`Exported to: ${c.green(outputPath)} (${formatSize(archiveStat.size)})`);
    console.log('');

    const requiredKeys = await detectRequiredApiKeys(pluginsDir, settingsPath);
    printApiKeyNotice(requiredKeys);
  } finally {
    // ── Clean up staging directory ───────────────────────────────────────
    await fs.rm(stagingDir, { recursive: true, force: true });
  }
}
