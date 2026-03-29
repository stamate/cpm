import { homedir } from 'node:os';
import { join } from 'node:path';

const CLAUDE_HOME = join(homedir(), '.claude');

/** Root Claude config directory (~/.claude) */
export function getClaudeHome() {
  return CLAUDE_HOME;
}

/** Directory containing per-project session data */
export function getProjectsDir() {
  return join(CLAUDE_HOME, 'projects');
}

/** Directory containing global session JSONL files */
export function getSessionsDir() {
  return join(CLAUDE_HOME, 'sessions');
}

/** Path to the global history file */
export function getHistoryPath() {
  return join(CLAUDE_HOME, 'history.jsonl');
}

/** Directory containing per-file edit history */
export function getFileHistoryDir() {
  return join(CLAUDE_HOME, 'fileHistory');
}

/** Path to the stats cache file */
export function getStatsCache() {
  return join(CLAUDE_HOME, 'statsCache.json');
}

/** Directory for debug/log output */
export function getDebugDir() {
  return join(CLAUDE_HOME, 'debug');
}

/** Directory containing todo files per project */
export function getTodosDir() {
  return join(CLAUDE_HOME, 'todos');
}

/** Directory containing session environment snapshots */
export function getSessionEnvDir() {
  return join(CLAUDE_HOME, 'sessionEnv');
}

/** Directory containing plugin configuration and cache */
export function getPluginsDir() {
  return join(CLAUDE_HOME, 'plugins');
}

/** Directory containing custom skills */
export function getSkillsDir() {
  return join(CLAUDE_HOME, 'skills');
}

/** Directory containing hook scripts */
export function getHooksDir() {
  return join(CLAUDE_HOME, 'hooks');
}

/** Path to the global CLAUDE.md file */
export function getClaudeMdPath() {
  return join(CLAUDE_HOME, 'CLAUDE.md');
}

/** Path to local settings override */
export function getSettingsLocalPath() {
  return join(CLAUDE_HOME, 'settings.local.json');
}

/** Path to the main settings file */
export function getSettingsPath() {
  return join(CLAUDE_HOME, 'settings.json');
}

/** Path to MCP auth cache */
export function getMcpAuthCachePath() {
  return join(CLAUDE_HOME, 'mcp-needs-auth-cache.json');
}

/** Directory containing plan files */
export function getPlansDir() {
  return join(CLAUDE_HOME, 'plans');
}

/** Directory containing task files */
export function getTasksDir() {
  return join(CLAUDE_HOME, 'tasks');
}

/** Directory containing backup files */
export function getBackupsDir() {
  return join(CLAUDE_HOME, 'backups');
}
