/**
 * Minimal JSON Schema subset for tool inputs: an object of string, integer,
 * number and boolean properties with enum, minimum, maximum, maxLength and
 * format "uuid"; arrays of strings (maxItems, item format/maxLength); and
 * flat objects of scalar values (maxProperties), used for field changes.
 * Enough to validate every tool here without a schema library.
 */

export interface PropSchema {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  format?: 'uuid' | 'date';
  default?: string | number | boolean;
  /** type "array": always an array of strings. */
  items?: {
    /** "object": plain JSON objects, checked by the tool itself. */
    type: 'string' | 'object';
    format?: 'uuid';
    maxLength?: number;
    enum?: readonly string[];
  };
  minItems?: number;
  maxItems?: number;
  /** type "object": flat map of string, number, boolean or null values. */
  maxProperties?: number;
  additionalProperties?: { type: readonly string[] };
}

export interface ObjectSchema {
  type: 'object';
  properties: Record<string, PropSchema>;
  required?: string[];
  additionalProperties: false;
}

export class ToolArgumentError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export type FlatValue = string | number | boolean | null;
export type ArgValue =
  | string
  | number
  | boolean
  | string[]
  | Record<string, FlatValue>
  | Record<string, unknown>[]
  | undefined;
export type Args = Record<string, ArgValue>;

export function validateArgs(schema: ObjectSchema, input: unknown): Args {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolArgumentError('Arguments must be an object');
  }
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => !(k in schema.properties));
  if (unknown.length > 0) {
    throw new ToolArgumentError(
      `Unknown argument(s): ${unknown.join(', ')}. Allowed: ${Object.keys(schema.properties).join(', ') || 'none'}`,
    );
  }
  const out: Args = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    let value = raw[key];
    if (value === undefined || value === null || value === '') {
      if (schema.required?.includes(key)) {
        throw new ToolArgumentError(`${key} is required`);
      }
      if (prop.default !== undefined) out[key] = prop.default;
      continue;
    }
    switch (prop.type) {
      case 'string': {
        if (typeof value === 'number') value = String(value);
        if (typeof value !== 'string') {
          throw new ToolArgumentError(`${key} must be a string`);
        }
        const s = value.trim();
        if (prop.maxLength !== undefined && s.length > prop.maxLength) {
          throw new ToolArgumentError(
            `${key} must be at most ${prop.maxLength} characters`,
          );
        }
        if (prop.format === 'uuid' && !UUID.test(s)) {
          throw new ToolArgumentError(`${key} must be a UUID`);
        }
        if (prop.format === 'date' && !DATE.test(s)) {
          throw new ToolArgumentError(`${key} must be a date like 2026-12-01`);
        }
        if (prop.enum && !prop.enum.includes(s)) {
          throw new ToolArgumentError(
            `${key} must be one of: ${prop.enum.join(', ')}`,
          );
        }
        out[key] = s;
        break;
      }
      case 'integer':
      case 'number': {
        const n = typeof value === 'string' ? Number(value) : value;
        if (typeof n !== 'number' || !Number.isFinite(n)) {
          throw new ToolArgumentError(`${key} must be a number`);
        }
        if (prop.type === 'integer' && !Number.isInteger(n)) {
          throw new ToolArgumentError(`${key} must be an integer`);
        }
        if (prop.minimum !== undefined && n < prop.minimum) {
          throw new ToolArgumentError(
            `${key} must be at least ${prop.minimum}`,
          );
        }
        if (prop.maximum !== undefined && n > prop.maximum) {
          throw new ToolArgumentError(`${key} must be at most ${prop.maximum}`);
        }
        out[key] = n;
        break;
      }
      case 'boolean': {
        if (value === 'true' || value === 'false') value = value === 'true';
        if (typeof value !== 'boolean') {
          throw new ToolArgumentError(`${key} must be true or false`);
        }
        out[key] = value;
        break;
      }
      case 'array': {
        if (!Array.isArray(value)) {
          throw new ToolArgumentError(`${key} must be an array`);
        }
        if (prop.maxItems !== undefined && value.length > prop.maxItems) {
          throw new ToolArgumentError(
            `${key} must have at most ${prop.maxItems} items`,
          );
        }
        if (prop.minItems !== undefined && value.length < prop.minItems) {
          throw new ToolArgumentError(
            `${key} must have at least ${prop.minItems} item(s)`,
          );
        }
        if (prop.items?.type === 'object') {
          const objects = value as unknown[];
          if (
            objects.some((o) => !o || typeof o !== 'object' || Array.isArray(o))
          ) {
            throw new ToolArgumentError(`${key} must contain objects`);
          }
          out[key] = objects as Record<string, unknown>[];
          break;
        }
        const items: string[] = [];
        for (const item of value as unknown[]) {
          if (typeof item !== 'string' || !item.trim()) {
            throw new ToolArgumentError(`${key} must contain strings`);
          }
          const v = item.trim();
          if (prop.items?.format === 'uuid' && !UUID.test(v)) {
            throw new ToolArgumentError(`${key} must contain UUIDs`);
          }
          if (prop.items?.maxLength && v.length > prop.items.maxLength) {
            throw new ToolArgumentError(
              `${key} items must be at most ${prop.items.maxLength} characters`,
            );
          }
          if (prop.items?.enum && !prop.items.enum.includes(v)) {
            throw new ToolArgumentError(
              `${key} items must be one of: ${prop.items.enum.join(', ')}`,
            );
          }
          items.push(v);
        }
        out[key] = [...new Set(items)];
        break;
      }
      case 'object': {
        if (typeof value !== 'object' || Array.isArray(value)) {
          throw new ToolArgumentError(`${key} must be an object`);
        }
        const entries = Object.entries(value as Record<string, unknown>);
        if (
          prop.maxProperties !== undefined &&
          entries.length > prop.maxProperties
        ) {
          throw new ToolArgumentError(
            `${key} must have at most ${prop.maxProperties} fields`,
          );
        }
        const flat: Record<string, FlatValue> = {};
        for (const [k, v] of entries) {
          if (
            v !== null &&
            typeof v !== 'string' &&
            typeof v !== 'number' &&
            typeof v !== 'boolean'
          ) {
            throw new ToolArgumentError(
              `${key}.${k} must be a string, number, boolean or null`,
            );
          }
          if (typeof v === 'string' && v.length > 20_000) {
            throw new ToolArgumentError(`${key}.${k} is too long`);
          }
          flat[k] = v;
        }
        out[key] = flat;
        break;
      }
    }
  }
  return out;
}

/** The scalar arguments only, for passing a tool's filters on as a query. */
export function scalarArgs(
  args: Args,
): Record<string, string | number | boolean | undefined> {
  const out: Record<string, string | number | boolean | undefined> = {};
  for (const [k, v] of Object.entries(args)) {
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      out[k] = v;
    }
  }
  return out;
}
