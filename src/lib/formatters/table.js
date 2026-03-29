// Terminal table formatter — zero external dependencies
// Uses raw ANSI escape codes for color output.

// ---------------------------------------------------------------------------
// ANSI Color helpers
// ---------------------------------------------------------------------------

const ESC = '\x1b[';
const RESET = `${ESC}0m`;

function wrap(code, s) {
  if (s == null || s === '') return '';
  return `${ESC}${code}m${s}${RESET}`;
}

export const colors = {
  cyan:    (s) => wrap('36', s),
  yellow:  (s) => wrap('33', s),
  green:   (s) => wrap('32', s),
  red:     (s) => wrap('31', s),
  magenta: (s) => wrap('35', s),
  bold:    (s) => wrap('1', s),
  dim:     (s) => wrap('2', s),
  white:   (s) => wrap('37', s),
};

// Shorthand alias
export const c = colors;

// ---------------------------------------------------------------------------
// Table formatting
// ---------------------------------------------------------------------------

/**
 * Format an array of objects as an aligned terminal table.
 *
 * @param {object[]} rows - Data rows
 * @param {object[]} columns - Column definitions
 * @param {string} columns[].key - Property name on each row
 * @param {string} columns[].label - Column header text
 * @param {string} [columns[].align='left'] - 'left' or 'right'
 * @param {string} [columns[].color] - Color name from `colors` to apply to cell values
 * @param {number} [columns[].width] - Fixed width (overrides auto-sizing)
 * @param {boolean} [columns[].truncate=true] - Whether to truncate long values
 * @param {object} [options]
 * @param {number} [options.maxWidth] - Override terminal width
 * @param {string} [options.separator='  '] - Column separator
 * @param {boolean} [options.header=true] - Whether to show header row
 * @returns {string} Formatted table string
 */
export function formatTable(rows, columns, options = {}) {
  const termWidth = options.maxWidth || process.stdout.columns || 120;
  const sep = options.separator || '  ';
  const showHeader = options.header !== false;

  if (!rows || rows.length === 0) {
    return colors.dim('No results.');
  }

  // Convert all cell values to strings
  const stringRows = rows.map((row) =>
    columns.map((col) => {
      const val = row[col.key];
      return val == null ? '' : String(val);
    })
  );

  // Calculate column widths
  const colWidths = columns.map((col, i) => {
    if (col.width) return col.width;

    const headerLen = (col.label || col.key).length;
    const maxDataLen = stringRows.reduce((max, row) => {
      return Math.max(max, stripAnsi(row[i]).length);
    }, 0);

    return Math.max(headerLen, maxDataLen);
  });

  // Shrink columns to fit terminal width if needed
  const totalSepWidth = sep.length * (columns.length - 1);
  const totalContentWidth = colWidths.reduce((a, b) => a + b, 0);
  const totalWidth = totalContentWidth + totalSepWidth;

  if (totalWidth > termWidth) {
    shrinkColumns(colWidths, columns, termWidth - totalSepWidth);
  }

  // Build output lines
  const lines = [];

  if (showHeader) {
    const headerCells = columns.map((col, i) => {
      const label = col.label || col.key;
      return colors.bold(pad(label, colWidths[i], col.align || 'left'));
    });
    lines.push(headerCells.join(sep));

    // Separator line
    const divider = columns.map((_, i) => colors.dim('─'.repeat(colWidths[i])));
    lines.push(divider.join(sep));
  }

  for (const row of stringRows) {
    const cells = columns.map((col, i) => {
      let value = row[i];
      const visibleLen = stripAnsi(value).length;
      const width = colWidths[i];
      const shouldTruncate = col.truncate !== false;

      // Truncate if needed
      if (shouldTruncate && visibleLen > width) {
        value = truncateStr(value, width);
      }

      // Pad
      value = pad(value, width, col.align || 'left');

      // Apply column color (only if no existing ANSI codes)
      if (col.color && colors[col.color] && !value.includes(ESC)) {
        value = colors[col.color](value);
      }

      return value;
    });

    lines.push(cells.join(sep));
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Strip ANSI escape codes for accurate length calculation.
 */
function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Pad a string (accounting for ANSI codes in length).
 */
function pad(str, width, align) {
  const visibleLen = stripAnsi(str).length;
  const diff = width - visibleLen;
  if (diff <= 0) return str;

  const spaces = ' '.repeat(diff);
  return align === 'right' ? spaces + str : str + spaces;
}

/**
 * Truncate a string to fit within maxLen, appending `...`.
 * Handles ANSI codes by stripping them for length calculation.
 */
function truncateStr(str, maxLen) {
  if (maxLen <= 3) return '.'.repeat(maxLen);

  const plain = stripAnsi(str);
  if (plain.length <= maxLen) return str;

  // For strings with ANSI codes, truncate the plain version and reset
  return plain.slice(0, maxLen - 3) + '...' + RESET;
}

/**
 * Shrink columns proportionally to fit within the available width.
 * Prefers shrinking wider/truncatable columns first.
 */
function shrinkColumns(widths, columns, availableWidth) {
  const currentTotal = widths.reduce((a, b) => a + b, 0);
  let excess = currentTotal - availableWidth;

  if (excess <= 0) return;

  // Shrink from the rightmost truncatable columns first
  for (let i = widths.length - 1; i >= 0 && excess > 0; i--) {
    if (columns[i].truncate === false) continue;

    const minWidth = Math.max(8, (columns[i].label || columns[i].key).length);
    const canShrink = widths[i] - minWidth;

    if (canShrink > 0) {
      const shrinkBy = Math.min(canShrink, excess);
      widths[i] -= shrinkBy;
      excess -= shrinkBy;
    }
  }
}

// Re-export stripAnsi for use in tests/other formatters
export { stripAnsi };
