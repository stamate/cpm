import { existsSync, readdirSync } from 'node:fs';

const decodeCache = new Map();

/**
 * Encode an absolute filesystem path into Claude's directory name format.
 *
 * Rules (matches Claude Code's actual encoding):
 *   - Path separators `/` become `-`
 *   - All dots `.` become `-`
 *   - All underscores `_` become `-`
 *
 * The leading `/` naturally becomes the leading `-`.
 *
 * Example: /Users/c/lab/ada-cartoons         -> -Users-c-lab-ada-cartoons
 * Example: /Users/c/.ssh-writing             -> -Users-c--ssh-writing
 * Example: /Users/c/lab/claude_session_mgr   -> -Users-c-lab-claude-session-mgr
 * Example: /Users/c/lab/medsocial/new.med.ro -> -Users-c-lab-medsocial-new-med-ro
 */
export function encodeProjectPath(absPath) {
  // Normalize to forward slashes (for consistency on Windows)
  let p = absPath.replace(/\\/g, '/');

  // Replace all `/`, `.`, and `_` with `-`
  p = p.replace(/[\/._]/g, '-');

  return p;
}

/**
 * Decode a Claude-encoded directory name back to an absolute filesystem path.
 *
 * Because the encoding is ambiguous (hyphens in real names look identical to
 * path separators or underscores), we resolve by reading actual directory
 * entries at each level and matching against the encoded string.
 *
 * Results are cached to avoid repeated filesystem checks.
 */
export function decodeProjectPath(dirName) {
  if (decodeCache.has(dirName)) {
    return decodeCache.get(dirName);
  }

  const result = resolveEncoded(dirName);
  decodeCache.set(dirName, result);
  return result;
}

/**
 * Clear the decode cache (useful for testing).
 */
export function clearDecodeCache() {
  decodeCache.clear();
}

/**
 * Encode a single path segment (directory name) the same way Claude does:
 *   - all `.` become `-`
 *   - all `_` become `-`
 *   - `-` stays `-`
 *
 * This does NOT replace `/` because a segment has no slashes.
 */
function encodeSegment(name) {
  return name.replace(/[._]/g, '-');
}

/**
 * Internal: attempt to resolve an encoded directory name to a real path.
 *
 * The encoded string always starts with `-` (from the leading `/`).
 * We strip that leading `-` and work with the remaining encoded string,
 * resolving it segment-by-segment against the filesystem.
 */
function resolveEncoded(encoded) {
  if (!encoded.startsWith('-')) {
    return null;
  }

  const rest = encoded.slice(1); // strip leading `-` (the encoded `/`)

  // Resolve greedily from filesystem root `/`
  return greedyResolve('', rest);
}

/**
 * Recursively resolve the encoded string against the filesystem.
 *
 * At each level, read directory entries from `currentPath`, encode each
 * entry name, and check if the remaining encoded string starts with that
 * encoded entry name (followed by `-` or end-of-string). Prefer the
 * longest matching entry name to be greedy.
 */
function greedyResolve(currentPath, remaining) {
  if (remaining.length === 0) {
    return currentPath;
  }

  // Read real directory entries at this level
  let entries;
  try {
    entries = readdirSync(currentPath || '/');
  } catch {
    // Directory doesn't exist or can't be read — fall back
    return fallbackDecode(currentPath, remaining);
  }

  // For each entry, encode its name and see if `remaining` starts with it.
  // Collect all matches, then try longest first (greedy).
  const matches = [];

  for (const entry of entries) {
    const encoded = encodeSegment(entry);
    if (encoded.length === 0) continue;

    // The remaining string should start with the encoded entry name,
    // followed by either `-` (another segment) or end of string (last segment).
    if (remaining === encoded) {
      // Exact match — this consumes the entire remaining string
      matches.push({ entry, consumeLen: encoded.length });
    } else if (remaining.startsWith(encoded + '-')) {
      // Partial match — more segments follow after the `-`
      matches.push({ entry, consumeLen: encoded.length + 1 }); // +1 for the `-` separator
    }
  }

  // Sort by longest consumed first (greedy)
  matches.sort((a, b) => b.consumeLen - a.consumeLen);

  for (const { entry, consumeLen } of matches) {
    const testPath = (currentPath || '') + '/' + entry;
    const newRemaining = remaining.slice(consumeLen);

    if (newRemaining.length === 0) {
      // This entry consumes everything — check it exists
      if (existsSync(testPath)) {
        return testPath;
      }
    } else {
      // Recurse into the directory
      const resolved = greedyResolve(testPath, newRemaining);
      if (resolved !== null) {
        return resolved;
      }
    }
  }

  // No filesystem match at this level — fallback
  return fallbackDecode(currentPath, remaining);
}

/**
 * Fallback: when no filesystem match is found, do a simple conversion
 * treating each `-` as `/`.
 *
 * Consecutive `--` signals a dot-prefixed segment (`.foo`).
 */
function fallbackDecode(currentPath, remaining) {
  const parts = remaining.split('-');
  let path = currentPath;
  let dotNext = false;

  for (const part of parts) {
    if (part === '') {
      // Empty part from `--`: next segment should be dot-prefixed
      dotNext = true;
    } else {
      if (dotNext) {
        path += '/.' + part;
        dotNext = false;
      } else {
        path += '/' + part;
      }
    }
  }

  return path;
}
