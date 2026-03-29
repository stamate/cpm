/**
 * Format data as pretty-printed JSON.
 *
 * @param {*} data - Any JSON-serializable value
 * @returns {string} Pretty-printed JSON string
 */
export function formatJson(data) {
  return JSON.stringify(data, null, 2);
}
