import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';

/**
 * Async generator that streams a JSONL file line by line, yielding parsed
 * JSON objects. Never loads the full file into memory.
 *
 * Corrupted/unparseable lines are skipped with a warning to stderr.
 */
export async function* parseJsonl(filePath) {
  const stream = createReadStream(filePath, { encoding: 'utf-8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;

      try {
        yield JSON.parse(trimmed);
      } catch {
        // Silently skip corrupted lines — resilience over noise
      }
    }
  } finally {
    stream.destroy();
  }
}

/**
 * Efficiently read the first and last JSONL entries from a file.
 *
 * For the first entry: reads just the first line.
 * For the last entry: seeks to the end of the file and reads backwards
 * to find the last newline, then parses that final line.
 *
 * This is O(1) regardless of file size — critical for 200MB+ files.
 */
export async function getSessionBounds(filePath) {
  const fh = await open(filePath, 'r');

  try {
    const { size } = await fh.stat();
    if (size === 0) return { first: null, last: null };

    // --- Read first line ---
    const first = await readFirstLine(fh);

    // --- Read last line (seek from end) ---
    const last = await readLastLine(fh, size);

    return { first, last };
  } finally {
    await fh.close();
  }
}

/**
 * Fast line count for a file — counts newline characters without parsing JSON.
 * Streams through the file in 64KB chunks, so memory usage stays constant.
 */
export async function countLines(filePath) {
  let count = 0;
  const stream = createReadStream(filePath, { encoding: 'utf-8', highWaterMark: 65536 });

  return new Promise((resolve, reject) => {
    stream.on('data', (chunk) => {
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === '\n') count++;
      }
    });
    stream.on('end', () => resolve(count));
    stream.on('error', reject);
  });
}

/**
 * Quick session summary: reads first+last line for timestamps, counts
 * total lines, and finds the first user message.
 *
 * Returns:
 *   { sessionId, slug, startedAt, endedAt, duration, lineCount,
 *     firstUserPrompt, gitBranch, version, model, cwd }
 */
export async function getSessionSummary(filePath) {
  const { first, last } = await getSessionBounds(filePath);

  if (!first) {
    return null;
  }

  // Count lines and find first user message via streaming
  let lineCount = 0;
  let firstUserPrompt = null;
  let gitBranch = null;
  let version = null;
  let model = null;
  let cwd = null;

  const stream = createReadStream(filePath, { encoding: 'utf-8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      lineCount++;

      // Only scan first ~50 lines for metadata to stay fast on huge files
      if (lineCount <= 50) {
        try {
          const entry = JSON.parse(trimmed);

          if (!firstUserPrompt && (entry.type === 'human' || entry.type === 'user') && entry.message) {
            const text = extractUserText(entry.message);
            if (text) firstUserPrompt = text;
          }

          if (!cwd && entry.cwd) cwd = entry.cwd;
          if (!version && entry.version) version = entry.version;
          if (!model && entry.model) model = entry.model;
          if (!gitBranch && entry.gitBranch) gitBranch = entry.gitBranch;
        } catch {
          // skip corrupted lines during metadata scan
        }
      }
    }
  } finally {
    stream.destroy();
  }

  const startedAt = extractTimestamp(first);
  const endedAt = extractTimestamp(last);
  const duration = startedAt && endedAt ? new Date(endedAt) - new Date(startedAt) : null;

  return {
    sessionId: first.sessionId || first.session_id || null,
    slug: first.slug || null,
    startedAt,
    endedAt,
    duration,
    lineCount,
    firstUserPrompt,
    gitBranch,
    version,
    model,
    cwd,
  };
}

/**
 * Async generator that yields JSONL entries matching any of the given types.
 */
export async function* filterByType(filePath, types) {
  const typeSet = new Set(types);

  for await (const entry of parseJsonl(filePath)) {
    if (entry.type && typeSet.has(entry.type)) {
      yield entry;
    }
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Read the first non-empty line from a file handle and parse it as JSON.
 */
async function readFirstLine(fh) {
  // Read a generous chunk for the first line (16KB should cover any single entry)
  const buf = Buffer.alloc(16384);
  const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
  if (bytesRead === 0) return null;

  const chunk = buf.toString('utf-8', 0, bytesRead);
  const newlineIdx = chunk.indexOf('\n');
  const firstLine = newlineIdx >= 0 ? chunk.slice(0, newlineIdx).trim() : chunk.trim();

  if (firstLine.length === 0) return null;

  try {
    return JSON.parse(firstLine);
  } catch {
    process.stderr.write(`Warning: could not parse first line of JSONL file\n`);
    return null;
  }
}

/**
 * Seek to the end of a file and read backwards to find the last complete line.
 */
async function readLastLine(fh, fileSize) {
  // Read the last chunk (up to 64KB — enough for any single JSONL entry)
  const chunkSize = Math.min(65536, fileSize);
  const buf = Buffer.alloc(chunkSize);
  const offset = fileSize - chunkSize;
  const { bytesRead } = await fh.read(buf, 0, chunkSize, offset);

  if (bytesRead === 0) return null;

  const chunk = buf.toString('utf-8', 0, bytesRead);

  // Find last non-empty line: strip trailing whitespace, then find last newline
  let end = chunk.length - 1;
  // Skip trailing whitespace/newlines
  while (end >= 0 && (chunk[end] === '\n' || chunk[end] === '\r' || chunk[end] === ' ')) {
    end--;
  }
  if (end < 0) return null;

  // Find the newline before the last line
  const lastNewline = chunk.lastIndexOf('\n', end);
  const lastLine = chunk.slice(lastNewline + 1, end + 1).trim();

  if (lastLine.length === 0) return null;

  try {
    return JSON.parse(lastLine);
  } catch {
    process.stderr.write(`Warning: could not parse last line of JSONL file\n`);
    return null;
  }
}

/**
 * Extract a timestamp from a JSONL entry (various field names).
 */
function extractTimestamp(entry) {
  if (!entry) return null;
  return entry.timestamp || entry.createdAt || entry.created_at || entry.ts || null;
}

/**
 * Extract plain text from a user message entry.
 * Messages can be a string or an array of content blocks.
 */
function extractUserText(message) {
  if (typeof message === 'string') {
    return message.slice(0, 200);
  }

  if (typeof message === 'object' && message !== null) {
    // Could be { content: "..." } or { content: [{type: "text", text: "..."}] }
    const content = message.content || message;

    if (typeof content === 'string') {
      return content.slice(0, 200);
    }

    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'text' && block.text) {
          return block.text.slice(0, 200);
        }
      }
    }
  }

  return null;
}
