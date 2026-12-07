/**
 * Shapes API responses before they are handed to an AI assistant.
 *
 * - Removes credential-like fields at any depth. Order responses, for
 *   example, embed the store's channel connection with its encrypted tokens.
 * - Shortens long strings (fashion descriptions can be ~85 KB of HTML).
 * - Caps the serialized size so one tool result cannot flood the context.
 */

const SECRET_KEY =
  /(token|secret|password|passwd|encrypted|credential|api[_-]?key|private[_-]?key|authorization|cookie)/i;

/** Keys that only cost tokens in search results. */
const NOISY_KEYS = new Set([
  'titleHighlight',
  'relevanceScore',
  'searchVector',
]);

export interface SanitizeOptions {
  maxString?: number;
  dropKeys?: string[];
}

export function sanitize(
  value: unknown,
  options: SanitizeOptions = {},
): unknown {
  const maxString = options.maxString ?? 4000;
  const drop = new Set([...(options.dropKeys ?? []), ...NOISY_KEYS]);
  const seen = new WeakSet<object>();

  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') {
      return v.length > maxString
        ? `${v.slice(0, maxString)}… [${v.length - maxString} more characters]`
        : v;
    }
    if (v === null || typeof v !== 'object') return v;
    if (depth > 12) return '[nested too deep]';
    if (seen.has(v)) return '[circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(v as Record<string, unknown>)) {
      if (SECRET_KEY.test(key) || drop.has(key)) continue;
      out[key] = walk(child, depth + 1);
    }
    return out;
  };
  return walk(value, 0);
}

export const MAX_RESULT_CHARS = 60_000;

export function toJsonText(
  value: unknown,
  maxChars = MAX_RESULT_CHARS,
): string {
  const text = JSON.stringify(value);
  if (text.length <= maxChars) return text;
  return (
    text.slice(0, maxChars) +
    `\n… [result truncated: ${text.length - maxChars} more characters. Ask for fewer results (lower limit) or a single record.]`
  );
}
