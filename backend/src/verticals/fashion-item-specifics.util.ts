/**
 * Item specifics as the source catalogue export writes them: JSON
 * ([{name, value}] or {name: value}) or `Name: Value; Name: Value`. Shared by
 * the import and the eBay aspect builder (no imports, to avoid a cycle with
 * fashion.config).
 */
export function parseSpecificPairs(raw: string): Array<[string, string]> {
  const text = raw.trim();
  if (!text) return [];

  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.flatMap((entry): Array<[string, string]> => {
        if (!entry || typeof entry !== 'object') return [];
        const record = entry as Record<string, unknown>;
        const name = String(record.name ?? record.Name ?? '').trim();
        const value = String(record.value ?? record.Value ?? '').trim();
        return name && value ? [[name, value]] : [];
      });
    }
    if (parsed && typeof parsed === 'object') {
      return Object.entries(parsed as Record<string, unknown>)
        .map(
          ([name, value]) =>
            [name.trim(), String(value ?? '').trim()] as [string, string],
        )
        .filter(([name, value]) => name && value);
    }
  } catch {
    // The source exporter normally writes `Name: Value; Name: Value`.
  }

  return text
    .split(/;(?=\s*[^;:\r\n]+\s*:)|\r?\n(?=\s*[^;:\r\n]+\s*:)/)
    .flatMap((part): Array<[string, string]> => {
      const colon = part.indexOf(':');
      return colon > 0
        ? [[part.slice(0, colon).trim(), part.slice(colon + 1).trim()]]
        : [];
    })
    .filter(([name, value]) => Boolean(name && value));
}

const normalizeName = (value: string) =>
  value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Imported values that hold a comma, keyed by normalized aspect name. A custom
 * item specific that still equals its imported value is one value on eBay,
 * even when it contains a comma ("Machine Wash Cold, With Like Colors").
 */
export function importedCommaValues(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof raw !== 'string' || !raw.includes(',')) return out;
  for (const [name, value] of parseSpecificPairs(raw))
    if (value.includes(',')) out.set(normalizeName(name), value.trim());
  return out;
}
