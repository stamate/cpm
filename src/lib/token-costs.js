/**
 * Per-million-token pricing for Claude models.
 */
export const MODEL_PRICING = {
  'claude-opus-4-6':             { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4-5-20251101':    { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-sonnet-4-6':           { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-sonnet-4-5-20250514':  { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-4-5-20251001':   { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
};

// Fallback pricing when model is unknown (use Sonnet pricing as a reasonable middle ground)
const DEFAULT_PRICING = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

/**
 * Estimate the cost of a request given token usage and model.
 *
 * @param {object} usage - Token usage from the API response
 * @param {number} usage.input_tokens - Direct input tokens
 * @param {number} usage.output_tokens - Output tokens generated
 * @param {number} [usage.cache_read_input_tokens] - Tokens read from cache
 * @param {number} [usage.cache_creation_input_tokens] - Tokens written to cache
 * @param {string} [model] - Model identifier
 * @returns {number} Estimated cost in US cents
 */
export function estimateCost(usage, model) {
  if (!usage) return 0;

  const pricing = findPricing(model);

  const inputTokens = usage.input_tokens || 0;
  const outputTokens = usage.output_tokens || 0;
  const cacheReadTokens = usage.cache_read_input_tokens || 0;
  const cacheWriteTokens = usage.cache_creation_input_tokens || 0;

  // Convert per-million pricing to per-token, then to cents
  const costDollars =
    (inputTokens * pricing.input / 1_000_000) +
    (outputTokens * pricing.output / 1_000_000) +
    (cacheReadTokens * pricing.cacheRead / 1_000_000) +
    (cacheWriteTokens * pricing.cacheWrite / 1_000_000);

  return costDollars * 100; // convert dollars to cents
}

/**
 * Format a cost in cents to a human-readable string.
 *
 * @param {number} cents - Cost in US cents
 * @returns {string} Formatted cost string (e.g., "$0.42", "$1.23", "$12.50")
 */
export function formatCost(cents) {
  if (cents == null || isNaN(cents)) return '$0.00';

  const dollars = cents / 100;

  if (dollars >= 1) {
    return `$${dollars.toFixed(2)}`;
  }

  // For sub-dollar amounts, show cents
  if (cents >= 1) {
    return `$${dollars.toFixed(2)}`;
  }

  // For very small amounts, show more precision
  if (cents >= 0.01) {
    return `$${dollars.toFixed(4)}`;
  }

  return '< $0.01';
}

/**
 * Find pricing for a model, matching by prefix if exact match not found.
 */
function findPricing(model) {
  if (!model) return DEFAULT_PRICING;

  // Exact match
  if (MODEL_PRICING[model]) return MODEL_PRICING[model];

  // Prefix match (handle model variants/versions)
  const modelLower = model.toLowerCase();
  for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
    if (modelLower.startsWith(key) || key.startsWith(modelLower)) {
      return pricing;
    }
  }

  // Family match
  if (modelLower.includes('opus')) {
    return MODEL_PRICING['claude-opus-4-6'];
  }
  if (modelLower.includes('sonnet')) {
    return MODEL_PRICING['claude-sonnet-4-6'];
  }
  if (modelLower.includes('haiku')) {
    return MODEL_PRICING['claude-haiku-4-5-20251001'];
  }

  return DEFAULT_PRICING;
}
