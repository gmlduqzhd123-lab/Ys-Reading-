// Hosted Edge Functions and the local CLI inject named keys as JSON.
// Never guess another key if "default" is missing, or log a parse error
// (the parser can include the offending value in its error message).
/**
 * @param {string | undefined} encoded
 * @param {"publishable" | "secret"} kind
 * @returns {string | null}
 */
export function defaultApiKey(encoded, kind) {
  if (!encoded) return null;
  try {
    const key = JSON.parse(encoded)?.default;
    const prefix = "sb_" + kind + "_";
    return typeof key === "string" && key.startsWith(prefix) &&
      /^[A-Za-z0-9_-]+$/.test(key.slice(prefix.length)) ? key : null;
  } catch {
    return null;
  }
}
