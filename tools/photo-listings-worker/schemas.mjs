/** Answer shapes for the two prompts (JSON Schema, passed to `claude --json-schema`). */
const text = { type: ['string', 'null'] };
const list = { type: 'array', items: { type: 'string' } };
const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const LABELS = object({
  stickers: { type: 'array', items: object({ sku: { type: 'string' }, partNumber: text }) },
});

export const VEHICLES = object({
  vehicles: {
    type: 'array',
    items: object({
      make: { type: 'string' },
      model: { type: 'string' },
      yearFrom: { type: 'integer' },
      yearTo: { type: 'integer' },
      evidence: { enum: ['page', 'sibling', 'number'] },
      source: { type: 'string' },
    }),
  },
  sure: { type: 'boolean' },
  reason: { type: 'string' },
});

export const ENRICH = object({
  items: {
    type: 'array',
    items: object({
      sku: text,
      skuSource: { enum: ['code', 'sticker', 'none'] },
      partNumber: text,
      otherPartNumbers: list,
      brand: text,
      partName: text,
      position: text,
      vehicles: {
        type: 'array',
        items: object({
          make: { type: 'string' },
          model: { type: 'string' },
          yearFrom: { type: 'integer' },
          yearTo: { type: 'integer' },
          evidence: { type: 'string' },
        }),
      },
      condition: { enum: ['used', 'new', 'for_parts'] },
      description: text,
      color: text,
      material: text,
      countryOfOrigin: text,
      features: list,
      packedWeightKg: { type: ['number', 'null'] },
      categoryId: text,
      comparableIds: list,
      photoIds: list,
      confidence: { enum: ['high', 'medium', 'low'] },
      problems: list,
    }),
  },
});
