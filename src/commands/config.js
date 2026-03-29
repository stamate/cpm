import { getPluginsDir, getSkillsDir, getHooksDir, getClaudeHome, getSettingsPath, getMcpAuthCachePath } from '../lib/paths.js';
import { colors as c } from '../lib/formatters/table.js';
import { formatJson } from '../lib/formatters/json.js';
import fs from 'node:fs/promises';
import path from 'node:path';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Safely read and parse a JSON file, returning null on any error. */
async function readJson(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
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

/** Shorten a path for display by replacing home with ~. */
function shortenPath(fullPath) {
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (fullPath.startsWith(home)) {
    return '~' + fullPath.slice(home.length);
  }
  return fullPath;
}

/** Extract the short script name from a full command path. */
function scriptName(command) {
  const hooksDir = getHooksDir();
  const home = process.env.HOME || process.env.USERPROFILE || '';
  if (command.startsWith(hooksDir)) {
    return command.slice(hooksDir.length + 1);
  }
  if (command.startsWith(home)) {
    return '~' + command.slice(home.length);
  }
  return command;
}

// ── Data Collectors ──────────────────────────────────────────────────────────

/** Collect plugin data: installed, marketplaces, blocked. */
async function collectPlugins() {
  const pluginsDir = getPluginsDir();

  // Installed plugins
  const installedData = await readJson(path.join(pluginsDir, 'installed_plugins.json'));
  const plugins = [];
  if (installedData && installedData.plugins) {
    for (const [key, entries] of Object.entries(installedData.plugins)) {
      // key is like "marketing-skills@marketingskills"
      const [pluginName, marketplace] = key.split('@');
      const entry = Array.isArray(entries) ? entries[0] : entries;
      plugins.push({
        name: pluginName,
        marketplace: marketplace || 'unknown',
        scope: entry?.scope || 'user',
      });
    }
  }

  // Marketplaces — merge known_marketplaces.json + extraKnownMarketplaces from settings
  const knownMkts = await readJson(path.join(pluginsDir, 'known_marketplaces.json')) || {};
  const settings = await readJson(getSettingsPath()) || {};
  const extraMkts = settings.extraKnownMarketplaces || {};

  const marketplaces = [];
  const allMkts = { ...knownMkts, ...extraMkts };
  for (const [name, data] of Object.entries(allMkts)) {
    const source = data?.source || data;
    let url = '';
    if (source?.url) {
      url = source.url.replace(/^https?:\/\//, '');
    } else if (source?.repo) {
      url = `github.com/${source.repo}`;
    }
    marketplaces.push({ name, url });
  }

  // Blocked plugins
  const blocklistData = await readJson(path.join(pluginsDir, 'blocklist.json'));
  const blocked = [];
  if (blocklistData && Array.isArray(blocklistData.plugins)) {
    for (const entry of blocklistData.plugins) {
      const pluginKey = entry.plugin || '';
      const name = pluginKey.split('@')[0] || pluginKey;
      blocked.push({
        name,
        reason: entry.reason || 'unknown',
      });
    }
  }

  return { plugins, marketplaces, blocked };
}

/** Collect MCP server data from settings + plugin cache. */
async function collectMcps() {
  const servers = [];
  const pluginsDir = getPluginsDir();
  const cacheDir = path.join(pluginsDir, 'cache');

  // 1. MCP servers from settings.json
  const settings = await readJson(getSettingsPath()) || {};
  if (settings.mcpServers) {
    for (const [name, config] of Object.entries(settings.mcpServers)) {
      const cmd = config.command
        ? [config.command, ...(config.args || [])].join(' ')
        : '(configured)';
      servers.push({ name, command: cmd, source: 'settings' });
    }
  }

  // 2. MCP servers from plugin cache .mcp.json files
  if (await exists(cacheDir)) {
    try {
      const marketplaceDirs = await fs.readdir(cacheDir, { withFileTypes: true });
      for (const mktDir of marketplaceDirs) {
        if (!mktDir.isDirectory()) continue;
        const mktPath = path.join(cacheDir, mktDir.name);
        const pluginDirs = await fs.readdir(mktPath, { withFileTypes: true });
        for (const plugDir of pluginDirs) {
          if (!plugDir.isDirectory()) continue;
          const plugPath = path.join(mktPath, plugDir.name);
          // Look in version subdirectories
          const versionDirs = await fs.readdir(plugPath, { withFileTypes: true });
          for (const verDir of versionDirs) {
            if (!verDir.isDirectory()) continue;
            const mcpFile = path.join(plugPath, verDir.name, '.mcp.json');
            const mcpData = await readJson(mcpFile);
            if (mcpData) {
              for (const [name, config] of Object.entries(mcpData)) {
                // Skip if already found from settings
                if (servers.some(s => s.name === name)) continue;
                const cmd = config.command
                  ? [config.command, ...(config.args || [])].join(' ')
                  : '(configured)';
                servers.push({
                  name,
                  command: cmd,
                  source: `plugin:${plugDir.name}`,
                });
              }
            }
          }
        }
      }
    } catch {
      // cache dir may not be readable
    }
  }

  // 3. Check auth status
  const authCache = await readJson(getMcpAuthCachePath()) || {};
  for (const server of servers) {
    if (authCache[server.name]) {
      server.status = 'Needs Auth';
    } else {
      server.status = 'OK';
    }
  }

  return servers;
}

/** Collect custom skill data. */
async function collectSkills() {
  const skillsDir = getSkillsDir();
  const skills = [];

  if (!(await exists(skillsDir))) return skills;

  try {
    const entries = await fs.readdir(skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(skillsDir, entry.name);
      if (entry.isDirectory()) {
        const size = await totalDirSize(fullPath);
        skills.push({
          name: entry.name,
          path: shortenPath(fullPath) + '/',
          size,
        });
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const stat = await fs.stat(fullPath);
        skills.push({
          name: entry.name.replace(/\.md$/, ''),
          path: shortenPath(fullPath),
          size: stat.size,
        });
      }
    }
  } catch {
    // skills dir may not exist
  }

  return skills;
}

/** Collect hooks from settings.json and scan hooks directory for scripts. */
async function collectHooks() {
  const settings = await readJson(getSettingsPath()) || {};
  const hooksConfig = settings.hooks || {};
  const hooksDir = getHooksDir();

  // Parse hook events from settings
  const events = {};
  for (const [eventName, matchers] of Object.entries(hooksConfig)) {
    const scripts = [];
    if (Array.isArray(matchers)) {
      for (const matcher of matchers) {
        if (matcher.hooks && Array.isArray(matcher.hooks)) {
          for (const hook of matcher.hooks) {
            if (hook.command) {
              scripts.push(scriptName(hook.command));
            }
          }
        }
      }
    }
    events[eventName] = scripts;
  }

  // Scan hooks directory for script files
  const hookScripts = [];
  if (await exists(hooksDir)) {
    try {
      await scanHookScripts(hooksDir, hookScripts);
    } catch {
      // skip
    }
  }

  return { events, hookScripts };
}

/** Recursively find executable/script files in the hooks directory. */
async function scanHookScripts(dirPath, results) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      await scanHookScripts(full, results);
    } else if (entry.isFile() && /\.(sh|py|js|ts|bash|zsh)$/.test(entry.name)) {
      const stat = await fs.stat(full);
      results.push({
        path: shortenPath(full),
        size: stat.size,
      });
    }
  }
}

/** Check API key environment variables. */
function collectApiKeys() {
  const keyNames = [
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GOOGLE_API_KEY',
    'S2_API_KEY',
    'SEMANTIC_SCHOLAR_API_KEY',
    'TAVILY_API_KEY',
    'HF_API_KEY',
    'OPENROUTER_API_KEY',
    'PERPLEXITY_API_KEY',
    'XAI_API_KEY',
    'UNSTRUCTURED_API_KEY',
    'VANTAGE_API_KEY',
  ];

  return keyNames.map(name => ({
    name,
    set: !!process.env[name],
  }));
}

// ── Display Functions ────────────────────────────────────────────────────────

function printPlugins({ plugins, marketplaces, blocked }) {
  console.log('');
  console.log(c.bold(`Plugins (${plugins.length} installed):`));
  if (plugins.length === 0) {
    console.log(c.dim('  (none)'));
  } else {
    // Calculate column widths for alignment
    const maxName = Math.max(...plugins.map(p => p.name.length));
    const maxMkt = Math.max(...plugins.map(p => p.marketplace.length));
    for (const p of plugins) {
      console.log(`  ${c.cyan(p.name.padEnd(maxName))}  ${c.dim(p.marketplace.padEnd(maxMkt))}  ${p.scope}`);
    }
  }

  console.log('');
  console.log(c.bold(`Marketplaces (${marketplaces.length}):`));
  if (marketplaces.length === 0) {
    console.log(c.dim('  (none)'));
  } else {
    const maxName = Math.max(...marketplaces.map(m => m.name.length));
    for (const m of marketplaces) {
      console.log(`  ${c.cyan(m.name.padEnd(maxName))}  ${c.dim(m.url)}`);
    }
  }

  if (blocked.length > 0) {
    console.log('');
    console.log(c.bold(`Blocked (${blocked.length}):`));
    const maxName = Math.max(...blocked.map(b => b.name.length));
    for (const b of blocked) {
      console.log(`  ${c.red(b.name.padEnd(maxName))}  reason: ${b.reason}`);
    }
  }
}

function printMcps(servers) {
  console.log('');
  console.log(c.bold('MCP Servers:'));
  if (servers.length === 0) {
    console.log(c.dim('  (none)'));
    return;
  }
  const maxName = Math.max(...servers.map(s => s.name.length));
  const maxCmd = Math.max(...servers.map(s => s.command.length));
  for (const s of servers) {
    const statusText = s.status === 'OK'
      ? c.green(s.status)
      : c.yellow(s.status);
    console.log(`  ${c.cyan(s.name.padEnd(maxName))}  ${c.dim(s.command.padEnd(maxCmd))}  ${statusText}`);
  }
}

function printSkills(skills) {
  console.log('');
  console.log(c.bold(`Custom Skills (${skills.length}):`));
  if (skills.length === 0) {
    console.log(c.dim('  (none)'));
    return;
  }
  const maxName = Math.max(...skills.map(s => s.name.length));
  const maxPath = Math.max(...skills.map(s => s.path.length));
  for (const s of skills) {
    console.log(`  ${c.cyan(s.name.padEnd(maxName))}  ${c.dim(s.path.padEnd(maxPath))}  ${formatSize(s.size)}`);
  }
}

function printHooks({ events, hookScripts }) {
  console.log('');
  console.log(c.bold('Hooks:'));
  const eventNames = Object.keys(events);
  if (eventNames.length === 0) {
    console.log(c.dim('  (none)'));
  } else {
    const maxEvent = Math.max(...eventNames.map(e => e.length));
    for (const [eventName, scripts] of Object.entries(events)) {
      const label = scripts.length > 0
        ? scripts.join(', ')
        : c.dim('(none)');
      console.log(`  ${c.cyan(eventName.padEnd(maxEvent))}  ${label}`);
    }
  }

  if (hookScripts.length > 0) {
    console.log('');
    console.log(c.bold('Hook Scripts:'));
    for (const s of hookScripts) {
      console.log(`  ${c.dim(s.path)}  ${formatSize(s.size)}`);
    }
  }
}

function printApiKeys(keys) {
  console.log('');
  console.log(c.bold('API Keys:'));
  const maxName = Math.max(...keys.map(k => k.name.length));
  for (const k of keys) {
    const status = k.set
      ? c.green('set') + ' ' + c.green('OK')
      : c.yellow('not set');
    console.log(`  ${k.name.padEnd(maxName)}  ${status}`);
  }
}

// ── Main Command ─────────────────────────────────────────────────────────────

export async function configCommand(options) {
  const showAll = !options.plugins && !options.mcps && !options.skills && !options.hooks && !options.keys;

  // Collect data for requested sections in parallel
  const [pluginData, mcpData, skillData, hookData, keyData] = await Promise.all([
    (showAll || options.plugins) ? collectPlugins() : null,
    (showAll || options.mcps) ? collectMcps() : null,
    (showAll || options.skills) ? collectSkills() : null,
    (showAll || options.hooks) ? collectHooks() : null,
    (showAll || options.keys) ? Promise.resolve(collectApiKeys()) : null,
  ]);

  // JSON output mode
  if (options.json) {
    const result = {};
    if (pluginData) result.plugins = pluginData;
    if (mcpData) result.mcpServers = mcpData;
    if (skillData) result.skills = skillData;
    if (hookData) result.hooks = hookData;
    if (keyData) result.apiKeys = keyData;
    console.log(formatJson(result));
    return;
  }

  // Pretty-print each section
  if (pluginData) printPlugins(pluginData);
  if (mcpData) printMcps(mcpData);
  if (skillData) printSkills(skillData);
  if (hookData) printHooks(hookData);
  if (keyData) printApiKeys(keyData);

  console.log('');
}
