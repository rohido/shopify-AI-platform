import type { RuleOptionEditor } from '@qa/core';
import type { z } from 'zod';

/**
 * How the settings UI edits each tunable, read from the rule's options schema. Default values
 * can't tell: an empty list could hold words or structured entries. A field picks a dedicated
 * editor with `.meta({ editor })`.
 */

const WRAPPERS = new Set(['default', 'optional', 'nullable', 'prefault', 'readonly']);
const DEDICATED: ReadonlySet<string> = new Set<RuleOptionEditor>(['collection-expectations']);

interface SchemaDef {
  type: string;
  innerType?: z.ZodType;
  element?: z.ZodType;
}

const defOf = (schema: z.ZodType): SchemaDef => schema.def as unknown as SchemaDef;

function editorOf(field: z.ZodType): RuleOptionEditor {
  const editor = field.meta()?.editor;
  if (typeof editor === 'string' && DEDICATED.has(editor)) {
    return editor as RuleOptionEditor;
  }
  let schema = field;
  while (WRAPPERS.has(defOf(schema).type) && defOf(schema).innerType) {
    schema = defOf(schema).innerType as z.ZodType;
  }
  const { type, element } = defOf(schema);
  switch (type) {
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'string':
    case 'enum':
      return 'text';
    case 'array':
      return element && ['string', 'enum'].includes(defOf(element).type) ? 'list' : 'json';
    default:
      return 'json';
  }
}

/** One editor per top-level option; null for schemas that aren't objects. */
export function optionEditorsOf(schema: z.ZodType): Record<string, RuleOptionEditor> | null {
  const shape = (schema as { shape?: Record<string, z.ZodType> }).shape;
  if (!shape) {
    return null;
  }
  return Object.fromEntries(Object.entries(shape).map(([key, field]) => [key, editorOf(field)]));
}
