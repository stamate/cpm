import {
  getClaudeHome, getProjectsDir, getSessionsDir, getHistoryPath,
  getStatsCache, getTodosDir, getPluginsDir, getSkillsDir, getHooksDir,
  getClaudeMdPath, getSettingsLocalPath, getSettingsPath,
  getMcpAuthCachePath, getPlansDir, getTasksDir,
} from '../lib/paths.js';
import { colors as c } from '../lib/formatters/table.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Check whether a path exists. */
async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Recursively copy a directory, with optional conflict handling. */
async function copyDirMerge(src, dest, { overwrite = false, skip = false } = {}) {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  let copied = 0;
  let skipped = 0;

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      const result = await copyDirMerge(srcPath, destPath, { overwrite, skip });
      copied += result.copied;
      skipped += result.skipped;
    } else {
      const destExists = await exists(destPath);
      if (destExists && !overwrite) {
        if (skip) {
          skipped++;
          continue;
        }
        // Default: skip conflicting files
        skipped++;
        continue;
      }
      await fs.copyFile(srcPath, destPath);
      copied++;
    }
  }

  return { copied, skipped };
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

/**
 * Remap a Claude-encoded directory name from one path prefix to another.
 *
 * Encoded dirs use `-` as separator: `-Users-old-lab-project` becomes
 * `-Users-new-lab-project` when remapping `/Users/old` to `/Users/new`.
 *
 * We encode both old and new prefixes, then do a simple string replacement
 * on the directory name.
 */
function remapEncodedDirName(dirName, oldPrefix, newPrefix) {
  // Encode the path prefixes to match directory name encoding
  const oldEncoded = oldPrefix.replace(/\//g, '-');
  const newEncoded = newPrefix.replace(/\//g, '-');

  if (dirName.startsWith(oldEncoded)) {
    return newEncoded + dirName.slice(oldEncoded.length);
  }
  return dirName;
}

/**
 * Rewrite path references inside a JSONL file, streaming line by line.
 *
 * Replaces occurrences of oldPrefix with newPrefix in each line's text
 * (covers cwd, project paths, and any embedded absolute paths).
 */
async function rewriteJsonlPaths(srcPath, destPath, oldPrefix, newPrefix) {
  const content = await fs.readFile(srcPath, 'utf8');
  const lines = content.split('\n');
  const rewritten = [];

  for (const line of lines) {
    if (line.trim().length === 0) {
      rewritten.push(line);
      continue;
    }
    // Replace all occurrences of the old path prefix with the new one
    rewritten.push(line.replaceAll(oldPrefix, newPrefix));
  }

  await fs.writeFile(destPath, rewritten.join('\n'));
}

/**
 * Rewrite paths inside all JSONL files in a directory (non-recursive for
 * the top-level JSONL files; recurses into subdirectories for subagent JSONL).
 */
async function rewriteProjectDirPaths(dirPath, oldPrefix, newPrefix) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      await rewriteJsonlPaths(full, full, oldPrefix, newPrefix);
    } else if (entry.isDirectory()) {
      await rewriteProjectDirPaths(full, oldPrefix, newPrefix);
    }
  }
}

/** Parse the --remap-paths flag value "old:new". */
function parseRemapPaths(value) {
  if (!value) return null;
  const colonIdx = value.indexOf(':');
  if (colonIdx === -1) {
    throw new Error(
      `Invalid --remap-paths format. Expected "old:new", got "${value}"`,
    );
  }
  const oldPrefix = value.slice(0, colonIdx);
  const newPrefix = value.slice(colonIdx + 1);
  if (!oldPrefix || !newPrefix) {
    throw new Error(
      `Invalid --remap-paths format. Both old and new paths are required.`,
    );
  }
  return { oldPrefix, newPrefix };
}

// ── Main import command ──────────────────────────────────────────────────────

export async function importCommand(archive, options) {
  const claudeHome = getClaudeHome();
  const projectsDir = getProjectsDir();
  const sessionsDir = getSessionsDir();
  const historyPath = getHistoryPath();
  const statsCachePath = getStatsCache();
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

  const dryRun = !!options.dryRun;
  const merge = !!options.merge;
  const force = !!options.force;

  // Parse path remapping
  let remap = null;
  if (options.remapPaths) {
    try {
      remap = parseRemapPaths(options.remapPaths);
    } catch (err) {
      console.error(c.red(err.message));
      process.exit(1);
    }
  }

  // ── Validate archive ───────────────────────────────────────────────────

  const absArchive = path.resolve(archive);
  if (!(await exists(absArchive))) {
    console.error(c.red(`Archive not found: ${absArchive}`));
    process.exit(1);
  }

  // ── Extract to temp directory ──────────────────────────────────────────

  const extractDir = path.join(os.tmpdir(), `cpm-import-${Date.now()}`);
  await fs.mkdir(extractDir, { recursive: true });

  try {
    execSync(`tar xzf "${absArchive}" -C "${extractDir}"`, { stdio: 'pipe' });
  } catch (err) {
    console.error(c.red(`Failed to extract archive: ${err.message}`));
    await fs.rm(extractDir, { recursive: true, force: true });
    process.exit(1);
  }

  try {
    // ── Read manifest ──────────────────────────────────────────────────

    const manifestPath = path.join(extractDir, 'manifest.json');
    if (!(await exists(manifestPath))) {
      console.error(c.red('Invalid archive: manifest.json not found'));
      process.exit(1);
    }

    let manifest;
    try {
      const raw = await fs.readFile(manifestPath, 'utf8');
      manifest = JSON.parse(raw);
    } catch (err) {
      console.error(c.red(`Failed to parse manifest: ${err.message}`));
      process.exit(1);
    }

    // ── Analyze what will be imported ────────────────────────────────

    const srcProjectsDir = path.join(extractDir, 'projects');
    const srcSessionsDir = path.join(extractDir, 'sessions');
    const srcHistoryPath = path.join(extractDir, 'history.jsonl');
    const srcStatsCachePath = path.join(extractDir, 'statsCache.json');
    const srcTodosDir = path.join(extractDir, 'todos');
    const srcSettingsPath = path.join(extractDir, 'settings.json');
    const srcSettingsLocalPath = path.join(extractDir, 'settings.local.json');
    const srcClaudeMdPath = path.join(extractDir, 'CLAUDE.md');
    const srcMcpAuthCachePath = path.join(extractDir, 'mcp-needs-auth-cache.json');
    const srcPluginsDir = path.join(extractDir, 'plugins');
    const srcSkillsDir = path.join(extractDir, 'skills');
    const srcHooksDir = path.join(extractDir, 'hooks');
    const srcPlansDir = path.join(extractDir, 'plans');
    const srcTasksDir = path.join(extractDir, 'tasks');

    // Count projects and detect conflicts
    let srcProjectNames = [];
    try {
      const entries = await fs.readdir(srcProjectsDir, { withFileTypes: true });
      srcProjectNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      // no projects dir
    }

    let newProjects = 0;
    let existingProjects = 0;
    let conflictProjects = 0;

    for (const name of srcProjectNames) {
      const destName = remap ? remapEncodedDirName(name, remap.oldPrefix, remap.newPrefix) : name;
      const destPath = path.join(projectsDir, destName);
      if (await exists(destPath)) {
        if (force) {
          existingProjects++;
        } else if (merge) {
          existingProjects++;
        } else {
          conflictProjects++;
        }
      } else {
        newProjects++;
      }
    }

    // Count session runtime files
    let srcSessionFiles = [];
    try {
      const entries = await fs.readdir(srcSessionsDir);
      srcSessionFiles = entries.filter((f) => f.endsWith('.json'));
    } catch {
      // no sessions dir
    }

    let newSessionFiles = 0;
    let conflictSessionFiles = 0;
    for (const file of srcSessionFiles) {
      if (await exists(path.join(sessionsDir, file))) {
        conflictSessionFiles++;
      } else {
        newSessionFiles++;
      }
    }

    // Count history entries
    let srcHistoryEntries = 0;
    if (await exists(srcHistoryPath)) {
      try {
        const content = await fs.readFile(srcHistoryPath, 'utf8');
        srcHistoryEntries = content.trim().split('\n').filter((l) => l.trim()).length;
      } catch {
        // skip
      }
    }

    const hasSettings = await exists(srcSettingsPath);
    const hasSettingsLocal = await exists(srcSettingsLocalPath);
    const hasTodos = await exists(srcTodosDir);
    const hasStatsCache = await exists(srcStatsCachePath);
    const hasClaudeMd = await exists(srcClaudeMdPath);
    const hasMcpAuthCache = await exists(srcMcpAuthCachePath);
    const hasPlugins = await exists(srcPluginsDir);
    const hasSkills = await exists(srcSkillsDir);
    const hasHooks = await exists(srcHooksDir);
    const hasPlans = await exists(srcPlansDir);
    const hasTasks = await exists(srcTasksDir);

    // Count new category items
    let srcPluginCount = 0;
    let hasPluginCache = false;
    if (hasPlugins) {
      try {
        const raw = await fs.readFile(path.join(srcPluginsDir, 'installed_plugins.json'), 'utf8');
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) srcPluginCount = arr.length;
      } catch {
        // count config files instead
        try {
          const entries = await fs.readdir(srcPluginsDir);
          srcPluginCount = entries.filter((f) => f.endsWith('.json')).length;
        } catch { /* skip */ }
      }
      hasPluginCache = await exists(path.join(srcPluginsDir, 'cache')) ||
                        await exists(path.join(srcPluginsDir, 'marketplaces'));
    }

    let srcSkillCount = 0;
    if (hasSkills) {
      try {
        const entries = await fs.readdir(srcSkillsDir);
        srcSkillCount = entries.length;
      } catch { /* skip */ }
    }

    let srcHookCount = 0;
    if (hasHooks) {
      try {
        const entries = await fs.readdir(srcHooksDir);
        srcHookCount = entries.filter((f) => !f.startsWith('.')).length;
      } catch { /* skip */ }
    }

    let srcPlanCount = 0;
    if (hasPlans) {
      try {
        const entries = await fs.readdir(srcPlansDir);
        srcPlanCount = entries.length;
      } catch { /* skip */ }
    }

    const source = manifest.exportedFrom || {};

    // ── Dry-run / preview ──────────────────────────────────────────────

    console.log('');
    console.log(c.bold('Import Preview:'));
    console.log(`  Archive: ${path.basename(absArchive)}`);
    console.log(
      `  Source:  ${source.hostname || 'unknown'} (${source.platform || '?'}, ${source.homedir || '?'})`,
    );
    console.log('');

    const totalSrcProjects = srcProjectNames.length;
    console.log(
      `  Projects:  ${totalSrcProjects} (${newProjects} new, ${existingProjects} existing, ${conflictProjects} conflict)`,
    );
    console.log(
      `  Sessions:  ${srcSessionFiles.length} runtime files (${newSessionFiles} new, ${conflictSessionFiles} conflict)`,
    );
    console.log(`  History:   ${srcHistoryEntries} entries to merge`);

    // Settings line
    const settingsParts = [
      hasSettings ? 'settings.json' : null,
      hasSettingsLocal ? 'settings.local.json' : null,
    ].filter(Boolean);
    if (settingsParts.length > 0) {
      console.log(`  Settings:  ${settingsParts.join(', ')}${force ? '' : ' (use --force to overwrite)'}`);
    }

    if (hasClaudeMd) console.log('  CLAUDE.md: included');
    if (hasPlugins) console.log(`  Plugins:   ${srcPluginCount} plugin configs`);
    if (hasSkills) console.log(`  Skills:    ${srcSkillCount} custom skills`);
    if (hasHooks) console.log(`  Hooks:     ${srcHookCount} hook scripts`);
    if (hasPlans) console.log(`  Plans:     ${srcPlanCount} plan files`);
    if (hasTasks) console.log('  Tasks:     included');
    if (hasTodos) console.log('  Todos:     included');

    if (remap) {
      console.log('');
      console.log(`  Path Remapping: ${remap.oldPrefix} -> ${remap.newPrefix}`);
    }
    console.log('');

    if (dryRun) {
      console.log(c.dim('Dry run — no changes made.'));
      console.log('');
      return;
    }

    // ── Perform import ─────────────────────────────────────────────────

    console.log('Importing Claude Code projects...');

    if (remap) {
      console.log(`  Path remapping: ${remap.oldPrefix} -> ${remap.newPrefix}`);
    }

    // Ensure destination directories exist
    await fs.mkdir(projectsDir, { recursive: true });
    await fs.mkdir(sessionsDir, { recursive: true });

    // ── Import projects ────────────────────────────────────────────────

    process.stdout.write('  Importing projects... ');
    let importedProjects = 0;
    let skippedProjects = 0;

    for (const name of srcProjectNames) {
      const srcPath = path.join(srcProjectsDir, name);
      const destName = remap ? remapEncodedDirName(name, remap.oldPrefix, remap.newPrefix) : name;
      const destPath = path.join(projectsDir, destName);

      const destExists = await exists(destPath);

      if (destExists && !force && !merge) {
        skippedProjects++;
        continue;
      }

      if (destExists && merge) {
        // Merge: copy new files, skip conflicts
        await copyDirMerge(srcPath, destPath, { overwrite: false, skip: true });
      } else if (destExists && force) {
        // Force: overwrite everything
        await copyDirMerge(srcPath, destPath, { overwrite: true });
      } else {
        // New project — straight copy
        await copyDirMerge(srcPath, destPath, { overwrite: true });
      }

      // Rewrite paths if remapping
      if (remap) {
        await rewriteProjectDirPaths(destPath, remap.oldPrefix, remap.newPrefix);
      }

      importedProjects++;
    }
    console.log(
      `done (${importedProjects} projects${skippedProjects > 0 ? `, ${skippedProjects} skipped` : ''})`,
    );

    // ── Import session runtime files ──────────────────────────────────

    process.stdout.write('  Importing session data... ');
    let importedSessionFiles = 0;
    let skippedSessionFiles = 0;

    for (const file of srcSessionFiles) {
      const srcPath = path.join(srcSessionsDir, file);
      const destPath = path.join(sessionsDir, file);
      const destExists = await exists(destPath);

      if (destExists && !force) {
        skippedSessionFiles++;
        continue;
      }

      if (remap) {
        // Rewrite path references inside the JSON
        let content = await fs.readFile(srcPath, 'utf8');
        content = content.replaceAll(remap.oldPrefix, remap.newPrefix);
        await fs.writeFile(destPath, content);
      } else {
        await fs.copyFile(srcPath, destPath);
      }
      importedSessionFiles++;
    }
    console.log(
      `done (${importedSessionFiles} files${skippedSessionFiles > 0 ? `, ${skippedSessionFiles} skipped` : ''})`,
    );

    // ── Merge history ──────────────────────────────────────────────────

    process.stdout.write('  Merging history... ');
    let mergedEntries = 0;
    let duplicateEntries = 0;

    if (await exists(srcHistoryPath)) {
      let srcLines;
      try {
        const content = await fs.readFile(srcHistoryPath, 'utf8');
        srcLines = content.trim().split('\n').filter((l) => l.trim());
      } catch {
        srcLines = [];
      }

      if (srcLines.length > 0) {
        // Build a set of existing entry keys for dedup (sessionId + timestamp)
        const existingKeys = new Set();
        if (await exists(historyPath)) {
          try {
            const existingContent = await fs.readFile(historyPath, 'utf8');
            const existingLines = existingContent.trim().split('\n').filter((l) => l.trim());
            for (const line of existingLines) {
              try {
                const entry = JSON.parse(line);
                const key = `${entry.sessionId || ''}:${entry.timestamp || entry.ts || ''}`;
                existingKeys.add(key);
              } catch {
                // skip corrupt
              }
            }
          } catch {
            // skip
          }
        }

        // Append new entries
        const newLines = [];
        for (let line of srcLines) {
          // Remap paths if needed
          if (remap) {
            line = line.replaceAll(remap.oldPrefix, remap.newPrefix);
          }

          try {
            const entry = JSON.parse(line);
            const key = `${entry.sessionId || ''}:${entry.timestamp || entry.ts || ''}`;
            if (existingKeys.has(key)) {
              duplicateEntries++;
            } else {
              newLines.push(line);
              existingKeys.add(key);
              mergedEntries++;
            }
          } catch {
            // Include unparseable lines as-is
            newLines.push(line);
            mergedEntries++;
          }
        }

        if (newLines.length > 0) {
          await fs.appendFile(historyPath, newLines.join('\n') + '\n');
        }
      }
    }
    console.log(`done (${mergedEntries} entries, ${duplicateEntries} duplicates)`);

    // ── Merge stats cache ──────────────────────────────────────────────

    if (hasStatsCache) {
      try {
        const srcStats = JSON.parse(await fs.readFile(srcStatsCachePath, 'utf8'));
        if (await exists(statsCachePath)) {
          const destStats = JSON.parse(await fs.readFile(statsCachePath, 'utf8'));
          // Merge: add entries from source that don't exist in dest
          const merged = { ...srcStats, ...destStats };
          await fs.writeFile(statsCachePath, JSON.stringify(merged, null, 2));
        } else {
          await fs.copyFile(srcStatsCachePath, statsCachePath);
        }
      } catch {
        // skip corrupt stats cache
      }
    }

    // ── Import todos ───────────────────────────────────────────────────

    if (hasTodos) {
      await fs.mkdir(todosDir, { recursive: true });
      await copyDirMerge(srcTodosDir, todosDir, {
        overwrite: force,
        skip: !force,
      });
    }

    // ── Import settings ────────────────────────────────────────────────

    if (hasSettings) {
      if (force || !(await exists(settingsPath))) {
        await fs.copyFile(srcSettingsPath, settingsPath);
      } else {
        console.log(c.yellow('  settings.json exists — skipped (use --force to overwrite)'));
      }
    }

    // ── Import settings.local.json ──────────────────────────────────

    if (hasSettingsLocal) {
      if (force || !(await exists(settingsLocalPath))) {
        await fs.copyFile(srcSettingsLocalPath, settingsLocalPath);
      } else {
        console.log(c.yellow('  settings.local.json exists — skipped (use --force to overwrite)'));
      }
    }

    // ── Import CLAUDE.md ────────────────────────────────────────────

    if (hasClaudeMd) {
      if (force || !(await exists(claudeMdPath))) {
        await fs.copyFile(srcClaudeMdPath, claudeMdPath);
      } else {
        console.log(c.yellow('  CLAUDE.md exists — skipped (use --force to overwrite)'));
      }
    }

    // ── Import MCP auth cache ───────────────────────────────────────

    if (hasMcpAuthCache) {
      if (force || !(await exists(mcpAuthCachePath))) {
        await fs.copyFile(srcMcpAuthCachePath, mcpAuthCachePath);
      } else {
        // silently skip — regenerable cache
      }
    }

    // ── Import plugins ──────────────────────────────────────────────

    if (hasPlugins) {
      process.stdout.write('  Importing plugins... ');
      await fs.mkdir(pluginsDir, { recursive: true });
      const pluginConfigFiles = ['config.json', 'installed_plugins.json', 'known_marketplaces.json', 'blocklist.json'];
      let importedPluginConfigs = 0;

      for (const configFile of pluginConfigFiles) {
        const srcFile = path.join(srcPluginsDir, configFile);
        const destFile = path.join(pluginsDir, configFile);
        if (await exists(srcFile)) {
          if (force || !(await exists(destFile))) {
            await fs.copyFile(srcFile, destFile);
            importedPluginConfigs++;
          }
        }
      }

      // Copy plugin cache if it was included in the archive
      if (hasPluginCache) {
        const srcCache = path.join(srcPluginsDir, 'cache');
        const srcMarketplaces = path.join(srcPluginsDir, 'marketplaces');
        if (await exists(srcCache)) {
          await copyDirMerge(srcCache, path.join(pluginsDir, 'cache'), { overwrite: force, skip: !force });
        }
        if (await exists(srcMarketplaces)) {
          await copyDirMerge(srcMarketplaces, path.join(pluginsDir, 'marketplaces'), { overwrite: force, skip: !force });
        }
      }

      console.log(`done (${importedPluginConfigs} config files)`);
      if (!hasPluginCache) {
        console.log(c.dim("  Run 'claude plugins install' to download plugin code"));
      }
    }

    // ── Import skills ───────────────────────────────────────────────

    if (hasSkills) {
      process.stdout.write('  Importing skills... ');
      await fs.mkdir(skillsDir, { recursive: true });
      const result = await copyDirMerge(srcSkillsDir, skillsDir, { overwrite: force, skip: !force });
      console.log(`done (${result.copied} copied${result.skipped > 0 ? `, ${result.skipped} skipped` : ''})`);
    }

    // ── Import hooks ────────────────────────────────────────────────

    if (hasHooks) {
      process.stdout.write('  Importing hooks... ');
      await fs.mkdir(hooksDir, { recursive: true });
      const result = await copyDirMerge(srcHooksDir, hooksDir, { overwrite: force, skip: !force });
      console.log(`done (${result.copied} copied${result.skipped > 0 ? `, ${result.skipped} skipped` : ''})`);
    }

    // ── Import plans ────────────────────────────────────────────────

    if (hasPlans) {
      process.stdout.write('  Importing plans... ');
      await fs.mkdir(plansDir, { recursive: true });
      const result = await copyDirMerge(srcPlansDir, plansDir, { overwrite: force, skip: !force });
      console.log(`done (${result.copied} copied${result.skipped > 0 ? `, ${result.skipped} skipped` : ''})`);
    }

    // ── Import tasks ────────────────────────────────────────────────

    if (hasTasks) {
      process.stdout.write('  Importing tasks... ');
      await fs.mkdir(tasksDir, { recursive: true });
      const result = await copyDirMerge(srcTasksDir, tasksDir, { overwrite: force, skip: !force });
      console.log(`done (${result.copied} copied${result.skipped > 0 ? `, ${result.skipped} skipped` : ''})`);
    }

    console.log('');
    console.log(c.green("Import complete.") + " Run 'cpm list' to verify.");
    console.log('');
  } finally {
    // ── Clean up extracted archive ───────────────────────────────────────
    await fs.rm(extractDir, { recursive: true, force: true });
  }
}
