#!/usr/bin/env node
import { program } from 'commander';
import { projectsCommand } from '../src/commands/projects.js';
import { showCommand } from '../src/commands/show.js';
import { statsCommand } from '../src/commands/stats.js';
import { searchCommand } from '../src/commands/search.js';
import { timelineCommand } from '../src/commands/timeline.js';
import { exportCommand } from '../src/commands/export.js';
import { importCommand } from '../src/commands/import.js';
import { cleanupCommand } from '../src/commands/cleanup.js';
import { configCommand } from '../src/commands/config.js';

program
  .name('cpm')
  .version('1.0.0')
  .description('Claude Project Manager — browse, analyze, and manage Claude Code projects');

// list — List all projects (default command)
program
  .command('list', { isDefault: true })
  .description('List all projects')
  .option('-s, --sort <field>', 'Sort by field (name|sessions|size|recent)', 'recent')
  .option('--json', 'Output as JSON')
  .action(projectsCommand);

// show — Show project details (aggregate of all sessions)
program
  .command('show <project>')
  .description('Show project details (aggregate of all sessions)')
  .option('--json', 'Output as JSON')
  .action(showCommand);

// stats — Usage statistics
program
  .command('stats')
  .description('Show usage statistics across all projects')
  .option('--period <period>', 'Time period (today|week|month|year|all)', 'all')
  .option('--by-model', 'Show breakdown by model (deep scan)')
  .option('--cost', 'Show token costs (deep scan)')
  .option('--json', 'Output as JSON')
  .action(statsCommand);

// search — Full-text search
program
  .command('search <query>')
  .description('Full-text search across projects')
  .option('-p, --project <path>', 'Filter to a specific project')
  .option('--type <type>', 'Message type filter (user|assistant|all)', 'all')
  .option('-n, --limit <n>', 'Max results to show', '20')
  .option('--context <n>', 'Characters of context around match', '0')
  .option('--json', 'Output as JSON')
  .action(searchCommand);

// export — Export projects for migration
program
  .command('export')
  .description('Export projects for migration')
  .option('-o, --output <path>', 'Output file path (default: cpm-export-YYYY-MM-DD.tar.gz)')
  .option('-p, --project <path>', 'Export only a specific project')
  .option('--include-file-history', 'Include file-history/ (can be large)')
  .option('--include-debug', 'Include debug logs')
  .option('--include-plugin-cache', 'Include plugin cache and marketplace data (large)')
  .option('--dry-run', 'Show what would be exported')
  .action(exportCommand);

// import — Import projects from archive
program
  .command('import <archive>')
  .description('Import projects from archive')
  .option('--dry-run', 'Show what would be imported')
  .option('--merge', 'Merge with existing (skip conflicts)')
  .option('--force', 'Overwrite existing data')
  .option('--remap-paths <old:new>', 'Remap paths (e.g., /Users/old:/Users/new)')
  .action(importCommand);

// cleanup — Remove stale data
program
  .command('cleanup')
  .description('Find and remove stale project data')
  .option('--stale', 'Find stale sessions with no user/assistant messages')
  .option('--older-than <days>', 'Find sessions older than N days')
  .option('--orphan-dirs', 'Find orphan session directories')
  .option('--empty-dirs', 'Find empty directories')
  .option('--dry-run', 'Show what would be removed (default behavior)')
  .option('--force', 'Actually delete files')
  .option('--json', 'Output as JSON')
  .action(cleanupCommand);

// timeline — ASCII activity timeline
program
  .command('timeline')
  .description('Show project activity timeline')
  .option('--period <period>', 'Time period (today|week|month)', 'week')
  .option('-p, --project <path>', 'Filter to a specific project')
  .option('--json', 'Output as JSON')
  .action(timelineCommand);

// config — Show installed plugins, MCPs, skills, hooks, and API keys
program
  .command('config')
  .description('Show installed plugins, MCPs, skills, hooks, and API keys')
  .option('--plugins', 'Show only plugins')
  .option('--mcps', 'Show only MCP servers')
  .option('--skills', 'Show only skills')
  .option('--hooks', 'Show only hooks')
  .option('--keys', 'Show only API key status')
  .option('--json', 'Output as JSON')
  .action(configCommand);

program.parse();
