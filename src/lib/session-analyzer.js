import { parseJsonl } from './jsonl-parser.js';
import { estimateCost } from './token-costs.js';

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Gap threshold for "active" vs "idle" time (5 minutes). */
const ACTIVE_GAP_MS = 5 * 60 * 1000;

/**
 * Calculate active duration: sum of consecutive-timestamp gaps that are
 * shorter than ACTIVE_GAP_MS.
 */
function computeActiveDuration(timestamps) {
  if (timestamps.length < 2) return 0;

  let active = 0;
  for (let i = 1; i < timestamps.length; i++) {
    const gap = timestamps[i].getTime() - timestamps[i - 1].getTime();
    if (gap < ACTIVE_GAP_MS) {
      active += gap;
    }
  }
  return active;
}

/**
 * Extract the text content from a message's content array.
 * Content can be a string or an array of { type: "text", text: "..." } blocks.
 */
function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/**
 * Generate a deterministic three-word slug from a UUID.
 * (Mirrors the implementation in discovery.js.)
 */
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

  const hex = uuid.replace(/-/g, '');
  const i0 = parseInt(hex.slice(0, 4), 16);
  const i1 = parseInt(hex.slice(4, 8), 16);
  const i2 = parseInt(hex.slice(8, 12), 16);

  const adj = adjectives[i0 % adjectives.length];
  const verb = verbs[i1 % verbs.length];
  const noun = nouns[i2 % nouns.length];

  return `${adj}-${verb}-${noun}`;
}

// ── Export ──────────────────────────────────────────────────────────────────────

/**
 * Perform a deep analysis of a session JSONL file.
 *
 * This does a full parse (every line) to extract detailed token usage,
 * tool counts, message breakdown, timing info, and the first user prompt.
 */
export async function analyzeSession(jsonlPath, options = {}) {
  const entries = [];
  for await (const entry of parseJsonl(jsonlPath)) {
    entries.push(entry);
  }

  if (entries.length === 0) {
    throw new Error(`Session file is empty: ${jsonlPath}`);
  }

  // ── Basic metadata from first entry ──────────────────────────────────────
  const first = entries[0];
  const last = entries[entries.length - 1];

  const sessionId = first.sessionId ?? null;
  const slug = sessionId ? slugFromUuid(sessionId) : null;
  const cwd = first.cwd ?? null;
  const gitBranch = first.gitBranch ?? null;
  const version = first.version ?? null;

  // ── Timestamps ───────────────────────────────────────────────────────────
  const timestamps = [];
  for (const entry of entries) {
    if (entry.timestamp) {
      timestamps.push(new Date(entry.timestamp));
    }
  }
  timestamps.sort((a, b) => a.getTime() - b.getTime());

  const startedAt = timestamps.length > 0 ? timestamps[0] : null;
  const endedAt = timestamps.length > 0 ? timestamps[timestamps.length - 1] : null;
  const wallClockDuration =
    startedAt && endedAt ? endedAt.getTime() - startedAt.getTime() : 0;
  const activeDuration = computeActiveDuration(timestamps);

  // ── Message counts ───────────────────────────────────────────────────────
  const messages = {
    user: 0,
    assistant: 0,
    progress: 0,
    system: 0,
    fileHistorySnapshot: 0,
    total: entries.length,
  };

  // ── Token usage ──────────────────────────────────────────────────────────
  const tokens = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheCreate: 0,
    totalCost: 0,
    byModel: {},
  };

  // ── Tool usage ───────────────────────────────────────────────────────────
  const tools = {};

  // ── First user prompt ────────────────────────────────────────────────────
  let firstUserPrompt = null;

  // ── Walk every entry ─────────────────────────────────────────────────────
  for (const entry of entries) {
    const entryType = entry.type;

    // Count message types
    switch (entryType) {
      case 'user':
        messages.user++;
        break;
      case 'assistant':
        messages.assistant++;
        break;
      case 'progress':
        messages.progress++;
        break;
      case 'system':
        messages.system++;
        break;
      case 'fileHistorySnapshot':
        messages.fileHistorySnapshot++;
        break;
      default:
        break;
    }

    // First user prompt
    if (entryType === 'user' && firstUserPrompt === null && entry.message?.content) {
      const text = extractTextContent(entry.message.content);
      if (text) {
        firstUserPrompt = text.length > 200 ? text.slice(0, 200) + '...' : text;
      }
    }

    // Token usage from assistant messages
    if (entryType === 'assistant' && entry.message?.usage) {
      const usage = entry.message.usage;
      const model = entry.message.model ?? entry.model ?? 'unknown';

      const input = usage.input_tokens ?? 0;
      const output = usage.output_tokens ?? 0;
      const cacheRead = usage.cache_read_input_tokens ?? 0;
      const cacheCreate = usage.cache_creation_input_tokens ?? 0;

      tokens.input += input;
      tokens.output += output;
      tokens.cacheRead += cacheRead;
      tokens.cacheCreate += cacheCreate;

      // Per-model breakdown
      if (!tokens.byModel[model]) {
        tokens.byModel[model] = {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheCreate: 0,
          cost: 0,
        };
      }
      tokens.byModel[model].input += input;
      tokens.byModel[model].output += output;
      tokens.byModel[model].cacheRead += cacheRead;
      tokens.byModel[model].cacheCreate += cacheCreate;

      // Cost for this entry
      const entryCost = estimateCost({
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreate,
      }, model);
      tokens.byModel[model].cost += entryCost;
      tokens.totalCost += entryCost;
    }

    // Tool usage from assistant messages
    if (entryType === 'assistant' && Array.isArray(entry.message?.content)) {
      for (const block of entry.message.content) {
        if (block.type === 'tool_use' && block.name) {
          tools[block.name] = (tools[block.name] ?? 0) + 1;
        }
      }
    }
  }

  return {
    sessionId,
    slug,
    cwd,
    gitBranch,
    version,

    // Timing
    startedAt,
    endedAt,
    wallClockDuration,
    activeDuration,

    // Message counts
    messages,

    // Token usage
    tokens,

    // Tool usage
    tools,

    // First user prompt
    firstUserPrompt,

    // Timestamps for timeline
    timestamps,
  };
}
