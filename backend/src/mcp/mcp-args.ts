/**
 * Minimal JSON Schema subset for tool inputs: an object of string, integer,
 * number and boolean properties with enum, minimum, maximum, maxLength and
 * format "uuid". Enough to validate every tool here without a schema library.
 */

export interface PropSchema {
  type: 'string' | 'integer' | 'number' | 'boolean';
  description?: string;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  format?: 'uuid' | 'date';
  default?: string | number | boolean;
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

export type Args = Record<string, string | number | boolean | undefined>;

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
    }
  }
  return out;
}
