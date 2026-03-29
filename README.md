# cpm — Claude Project Manager

Browse, analyze, search, and migrate your [Claude Code](https://claude.ai/claude-code) projects.

`cpm` reads the `~/.claude/` directory to give you full visibility into every project you've used Claude Code with — session history, token usage, cost estimates, tool calls, and more. When you move to a new machine, `cpm export` + `cpm import` migrates everything with zero data loss.

## Install

**One-liner** (macOS / Linux / WSL):

```bash
curl -fsSL https://raw.githubusercontent.com/stamate/cpm/main/install.sh | bash
```

**Or with npm directly:**

```bash
npm install -g github:stamate/cpm
```

**Requirements:** Node.js 18+ (you already have this if you use Claude Code)

## Commands

### `cpm list` — List all projects

```
cpm list [--sort <name|sessions|size|recent>] [--json]
```

```
PROJECT                                      SESSIONS  SUBAGENTS      SIZE  LAST ACTIVE   MEMORY
───────────────────────────────────────────  ────────  ─────────  ────────  ────────────  ──────
/Users/c/lab/claude_project_manager                 1          1    5.7 MB  just now      —
/Users/c/lab/PROIECTE/SECURE                        3          3   68.7 MB  just now      —
/Users/c/lab/websites                               1          1    8.3 MB  2 hours ago   —
/Users/c/lab/acorai/mobile-app                      2          2   10.4 MB  6 hours ago   —
/Users/c/lab/PROIECTE/TEZA                          1          1    2.0 MB  6 hours ago   —
/Users/c/lab/ada-cartoons                           7          2    1.4 MB  1 week ago    —
/Users/c/lab/CLARA/date-sintetice                  11          8   15.1 MB  1 week ago    —
/Users/c/lab/polyclaw/polyclaw                      1          3  726.0 KB  4 weeks ago   —

24 projects, 42 total sessions, 196.9 MB total size
```

### `cpm show <project>` — Project details

```
cpm show <project-name> [--json]
```

Shows aggregate statistics across all sessions in a project.

```
Project:     /Users/c/lab/ada-cartoons
Sessions:    7
Subagents:   4
Size:        1.4 MB

First Used:  2026-03-19 18:07 (1 week ago)
Last Used:   2026-03-19 21:18 (1 week ago)
Total Time:  3h 10m (wall clock)
Active Time: 1h 2m

Messages:    623 total (user: 132, assistant: 195, progress: 223)
Tokens:      Input: 287 | Output: 41,758 | Cache Read: 7,162,894
Est. Cost:   $20.22

Tool Usage:
  Edit             35 calls
  Bash             27 calls
  Read             20 calls
  Write            14 calls
  Agent            4 calls
  ToolSearch       3 calls
  ExitPlanMode     2 calls
  AskUserQuestion  1 calls

Sessions:
  [0de8a821] idle-flowing-fern        —    < 1m  296 lines
  [3d0facd6] pale-inking-flare        —    < 1m  161 lines
  [7306ee7a] glad-mixing-lake         2026-03-19 18:07     16m  138 lines
  [070ba0a7] lush-nesting-jetty       2026-03-19 18:45    < 1m  7 lines
  [f6187462] young-gliding-peak       2026-03-19 18:45    < 1m  7 lines
  [e6770ab4] xenon-grazing-mesa       2026-03-19 18:45    < 1m  7 lines
  [41c105d9] bold-lifting-dale        2026-03-19 18:51    < 1m  7 lines
```

### `cpm config` — Show your setup

```
cpm config [--plugins] [--mcps] [--skills] [--hooks] [--keys] [--json]
```

Shows installed plugins, MCP servers, custom skills, hooks, and API key status.

```
API Keys:
  ANTHROPIC_API_KEY         not set
  OPENAI_API_KEY            not set
  GOOGLE_API_KEY            set OK
  S2_API_KEY                set OK
  SEMANTIC_SCHOLAR_API_KEY  set OK
  TAVILY_API_KEY            set OK
  HF_API_KEY                set OK
  OPENROUTER_API_KEY        set OK
  PERPLEXITY_API_KEY        not set
  XAI_API_KEY               not set
  UNSTRUCTURED_API_KEY      set OK
  VANTAGE_API_KEY           set OK
```

### `cpm stats` — Usage statistics

```
cpm stats [--period <today|week|month|year|all>] [--cost] [--json]
```

```
=== Claude Code Usage Statistics ===
  Period: week

Overview:
  Total Projects:  6
  Total Sessions:  6
  Active Sessions: 2
  Time Span:       2026-03-25 to 2026-03-29 (4 days)

Time:
  Total Wall Clock:  11d 9h
  Avg Session:       1d 21h
  Longest Session:   3d (quick-drifting-peak)

Messages:
  Total Entries:     6,358
  Avg per Session:   1,060

Activity by Hour:
  00 |
  ...
  09 |========================================
  10 |========================================
  11 |====================
  12 |
  13 |====================
  14 |====================
  15 |====================
  16 |========================================
  17 |========================================
  ...
  23 |
```

### `cpm search <query>` — Full-text search

```
cpm search <query> [-p <project>] [-n <limit>] [--type <user|assistant|all>] [--json]
```

```
$ cpm search "YouTube" -n 3

ada-cartoons (/Users/c/lab/ada-cartoons)
  [070ba0a7] 2026-03-19 18:45  user
    Generate exactly 8 YouTube search queries to find cartoon episodes about
    "friendship" for toddlers (ages 2...
  [7306ee7a] 2026-03-19 18:09  user
    ...and it will look for cartoon episodes on youtube (they can be different
    cartoons, we want episodes) that have that thematic in t...

Found 3 matches across 2 projects
```

### `cpm export` — Export for migration

```
cpm export [-o <path>] [-p <project>] [--include-plugin-cache] [--include-file-history] [--dry-run]
```

```
Export Preview:
  Projects:        24 (196.8 MB)
  Sessions:        3 runtime files
  History:         630 entries (170.6 KB)
  Settings:        settings.json + settings.local.json
  CLAUDE.md:       2.3 KB
  Plugins:         12 installed (config only)
  Skills:          5 custom skills (468.5 KB)
  Hooks:           1 hook scripts
  Plans:           12 plan files
  Tasks:           21 task files
  Plugin Cache:    [not included] (66.4 MB)
  File History:    [not included]
  Debug Logs:      [not included] (18.0 MB)

  Estimated archive size: ~121.3 MB
  Output: cpm-export-2026-03-29.tar.gz

Required API keys for this export:
  Add these to your shell profile on the new host:

  export GOOGLE_API_KEY=""
  export OPENROUTER_API_KEY=""
```

### `cpm import <archive>` — Import on new host

```
cpm import <archive> [--remap-paths <old:new>] [--merge] [--force] [--dry-run]
```

Example migration to a new machine:

```bash
# On old machine
cpm export -o ~/claude-backup.tar.gz

# Copy to new machine, then:
cpm import ~/claude-backup.tar.gz --remap-paths "/Users/old:/home/new" --merge
```

The `--remap-paths` flag rewrites all internal path references so Claude Code recognizes the imported projects in their new location. Everything is preserved: session history, tool results, subagent conversations, memory files, plugins, skills, hooks, and settings.

### `cpm cleanup` — Remove stale data

```
cpm cleanup [--stale] [--orphan-dirs] [--older-than <days>] [--force]
```

Always dry-run by default. Requires `--force` to actually delete.

```
Cleanup Analysis (dry-run):

Stale Data (sessions with no user/assistant messages):
  bank has 1 stale session
    [5adfa190] 0 messages
  date-sintetice has 3 stale sessions
    [319d0348] 0 messages
    [b4ac1b64] 0 messages
    [f3a19c7f] 0 messages

Summary: 4 stale sessions across 2 projects
         Reclaimable space: ~12.4 KB

Run with --force to delete. This cannot be undone!
```

### `cpm timeline` — Activity timeline

```
cpm timeline [--period <today|week|month>] [-p <project>] [--json]
```

Renders an ASCII timeline of when you used Claude Code, color-coded by project.

## Migration Guide

Moving to a new machine? Here's the full process:

1. **Export everything:**
   ```bash
   cpm export -o ~/claude-migration.tar.gz
   ```

2. **Copy the archive** to your new machine (scp, USB, cloud storage, etc.)

3. **Install cpm** on the new machine:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/stamate/cpm/main/install.sh | bash
   ```

4. **Import with path remapping:**
   ```bash
   cpm import ~/claude-migration.tar.gz \
     --remap-paths "/Users/olduser:/home/newuser" \
     --merge
   ```

5. **Set up API keys** (the export tells you which ones are needed):
   ```bash
   # Add to ~/.bashrc or ~/.zshrc
   export GOOGLE_API_KEY="your-key"
   export OPENROUTER_API_KEY="your-key"
   ```

6. **Reinstall plugin code** (config is migrated, but cache is regenerable):
   ```bash
   claude plugins install
   ```

7. **Verify:**
   ```bash
   cpm list
   cpm config
   ```

## What gets exported

| Category | Included | Notes |
|----------|----------|-------|
| Project session data | Always | Full conversation history, tool results, subagents |
| Settings | Always | settings.json + settings.local.json |
| CLAUDE.md | Always | Global instructions |
| Plugin configs | Always | Registry, marketplaces, blocklist |
| Custom skills | Always | All skill definitions |
| Hooks | Always | Hook scripts and configs |
| History | Always | Global command history |
| Plans & tasks | Always | Planning documents and todos |
| Plugin cache | `--include-plugin-cache` | 66+ MB, can be regenerated |
| File history | `--include-file-history` | File version backups |
| Debug logs | `--include-debug` | Debug output |
| API keys | Never | Detected and listed, but never exported |

## How it works

Claude Code stores all project data in `~/.claude/`:

```
~/.claude/
├── projects/                    # One directory per project
│   └── -Users-c-lab-myproject/  # Path-encoded project name
│       ├── <uuid>.jsonl         # Session conversation transcript
│       └── <uuid>/              # Session artifacts
│           ├── subagents/       # Agent conversations
│           └── tool-results/    # Cached tool outputs
├── plugins/                     # Installed plugin configs & cache
├── skills/                      # Custom skill definitions
├── hooks/                       # Hook scripts
├── settings.json                # Global configuration
├── history.jsonl                # Command history
└── CLAUDE.md                    # Global instructions
```

`cpm` reads this data using streaming parsers that handle files of any size without loading them into memory. Session durations are calculated from JSONL timestamps, with "active time" excluding idle gaps longer than 5 minutes. Token costs are estimated using current Anthropic pricing.

## Requirements

- **Node.js 18+** — Claude Code requires Node.js, so you likely already have it
- **Works on:** macOS, Linux, WSL
- **Dependencies:** Only [commander](https://github.com/tj/commander.js) (installed automatically)

## License

MIT
