/**
 * **Numbers that arrived as strings** (ADR 0051 §2).
 *
 * SQL engines disagree about how a 64-bit integer or a decimal crosses the wire:
 * ClickHouse, for one, can render them as JSON strings. The registry declares which
 * columns are numbers, so it can tell a string-encoded count from a mesh that is
 * called `"42"`. Two places repair with it:
 *
 * - every store, where rows leave its driver: `coerceRows` in `@uptimizr/db`, which
 *   adds what to do with a value that is no number;
 * - the agent clients, before they check an answer: a published `@uptimizr/mcp` can
 *   be pointed at a collector whose store didn't do that.
 *
 * What the registry does not declare a number is left alone, and so is `null`: a
 * measure without data must not become `0`. Pure: nothing is logged, thrown or
 * mutated, and an input with nothing to repair is returned as it is, not copied.
 */

import { z } from "zod";
import {
  comparisonResultSchema,
  comparisonRowSchema,
  moversSummarySchema,
  queryPlanSchema,
  structuredEnvelopeSchema,
} from "./envelopes.js";
import { getMetric, type MetricDefinition, type MetricId } from "./registry.js";

/** A value in a place for a number that is neither a number nor a string of one. */
export interface UnreadableNumber {
  metric: MetricId;
  /** The row's column. For a number nested in it, the column it is nested in. */
  column: string;
  value: unknown;
}

/** Options for {@link coerceRows}. */
export interface CoerceRowsOptions {
  /** Called for every value that had to be left as it is. */
  onUnreadable?: (found: UnreadableNumber) => void;
  /**
   * Round an integer that a JS number can't hold exactly, instead of leaving the
   * string. A store does, because its driver rounds the ones it reads as numbers.
   */
  roundLargeIntegers?: boolean;
}

/**
 * A plain decimal, as a database writes one. `Number()` alone would also take `""` and `0x10`.
 * No two parts can match the same digits, so a long string that isn't one fails fast.
 */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** The number a string encodes, or `undefined` when it encodes none that fits. */
function parseNumber(text: string, roundLargeIntegers: boolean): number | undefined {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  if (Number.isInteger(parsed) && !Number.isSafeInteger(parsed) && !roundLargeIntegers) {
    return undefined;
  }
  return parsed;
}

/** The parts of a Zod definition this module reads. */
interface SchemaDef {
  type: string;
  innerType?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  items?: readonly z.ZodType[];
  valueType?: z.ZodType;
  options?: readonly z.ZodType[];
  discriminator?: string;
}

/** The definition under `.nullable()`, `.optional()` and `.default()`. */
function definitionOf(schema: z.ZodType): SchemaDef {
  let def = schema.def as unknown as SchemaDef;
  while (def.innerType != null) def = def.innerType.def as unknown as SchemaDef;
  return def;
}

/** The schemas directly inside an object, array, tuple, record or union. */
function childrenOf(def: SchemaDef): readonly z.ZodType[] {
  if (def.type === "object") return Object.values(def.shape ?? {});
  if (def.type === "tuple") return def.items ?? [];
  if (def.type === "union") return def.options ?? [];
  if (def.type === "array") return def.element ? [def.element] : [];
  if (def.type === "record") return def.valueType ? [def.valueType] : [];
  return [];
}

function isNumber(schema: z.ZodType): boolean {
  return definitionOf(schema).type === "number";
}

function holdsNumber(schema: z.ZodType): boolean {
  return isNumber(schema) || childrenOf(definitionOf(schema)).some(holdsNumber);
}

type Fields = readonly (readonly [name: string, schema: z.ZodType, isNumber: boolean])[];

/** The fields of an object schema that are, or hold, a number. Memoised per schema. */
const fieldsWithNumbers = new WeakMap<object, Fields>();

function numberFields(shape: Record<string, z.ZodType>): Fields {
  let fields = fieldsWithNumbers.get(shape);
  if (fields == null) {
    fields = Object.entries(shape)
      .filter(([, schema]) => holdsNumber(schema))
      .map(([name, schema]) => [name, schema, isNumber(schema)] as const);
    fieldsWithNumbers.set(shape, fields);
  }
  return fields;
}

/** Repairs one value, or returns it unchanged. `column` is the outermost field it is in. */
type Parse = (value: unknown, column: string) => unknown;

/** `items` with `repair` applied; the same array when no item changed. */
function mapChanged<T>(items: readonly T[], repair: (item: T, index: number) => T): T[] {
  let out: T[] | undefined;
  items.forEach((item, index) => {
    const repaired = repair(item, index);
    if (repaired !== item) out ??= [...items];
    if (out != null) out[index] = repaired;
  });
  return out ?? (items as T[]);
}

/** Apply `parse` wherever `schema` declares a number and the value is present. */
function repairValue(schema: z.ZodType, value: unknown, parse: Parse, column: string): unknown {
  if (value == null) return value;
  const def = definitionOf(schema);
  if (def.type === "number") return typeof value === "number" ? value : parse(value, column);
  if (def.type === "union") {
    // Its tag says which option it is. One without a tag is `string | number`: nothing to repair.
    const tag = def.discriminator;
    if (tag == null || typeof value !== "object") return value;
    const name = (value as Record<string, unknown>)[tag];
    const option = def.options?.find(
      (one) => definitionOf(one).shape?.[tag]?.safeParse(name).success,
    );
    return option ? repairValue(option, value, parse, column) : value;
  }
  if (Array.isArray(value)) {
    if (def.type === "tuple") {
      return mapChanged(value, (item, i) =>
        def.items?.[i] ? repairValue(def.items[i], item, parse, column) : item,
      );
    }
    const element = def.type === "array" ? def.element : undefined;
    if (element == null || !holdsNumber(element)) return value;
    return mapChanged(value, (item) => repairValue(element, item, parse, column));
  }
  if (typeof value !== "object") return value;
  if (def.type === "object") {
    return repairFields(numberFields(def.shape ?? {}), value, parse, column);
  }
  if (def.type === "record" && def.valueType != null && holdsNumber(def.valueType)) {
    const { valueType } = def;
    const fields = Object.keys(value).map(
      (name) => [name, valueType, isNumber(valueType)] as const,
    );
    return repairFields(fields, value, parse, column);
  }
  return value;
}

/** `value` with its `fields` repaired; the same object when none changed. */
function repairFields<T extends object>(
  fields: Fields,
  value: T,
  parse: Parse,
  column?: string,
): T {
  const source = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const [name, schema, numeric] of fields) {
    const current = source[name];
    // The usual case, without a call: every cell of a store's result comes through here.
    if (current == null || typeof current === "number") continue;
    const outermost = column ?? name;
    const repaired = numeric
      ? parse(current, outermost)
      : repairValue(schema, current, parse, outermost);
    if (repaired === current) continue;
    copy ??= { ...source };
    copy[name] = repaired;
  }
  return (copy as T | undefined) ?? value;
}

/** The columns of a registry `row` schema that are numbers themselves. */
export function numericColumns(row: z.ZodObject): readonly string[] {
  return numberFields(row.shape)
    .filter(([, , numeric]) => numeric)
    .map(([name]) => name);
}

function resolveMetric(
  metric: MetricId | MetricDefinition | undefined,
): MetricDefinition | undefined {
  return typeof metric === "string" ? getMetric(metric) : metric;
}

/** The numeric columns of a metric, by id or definition; `[]` when unknown. */
export function numericColumnsOfMetric(
  metric: MetricId | MetricDefinition | undefined,
): readonly string[] {
  const definition = resolveMetric(metric);
  return definition ? numericColumns(definition.row) : [];
}

/**
 * The rows of a metric, with every string-encoded number parsed that its registry
 * `row` declares. Everything else stays: names that look like numbers, `null`,
 * columns the registry doesn't know, and strings that are no number or one too
 * large to be exact.
 *
 * Returns the input array itself when nothing changed, and otherwise a new one in
 * which only the changed rows are copies. Rows of an unknown metric pass through.
 */
export function coerceRows<T>(
  metric: MetricId | MetricDefinition | undefined,
  rows: readonly T[],
  options: CoerceRowsOptions = {},
): T[] {
  const definition = resolveMetric(metric);
  if (definition == null) return rows as T[];
  const { onUnreadable, roundLargeIntegers = false } = options;
  const parse: Parse = (value, column) => {
    const parsed = typeof value === "string" ? parseNumber(value, roundLargeIntegers) : undefined;
    if (parsed === undefined) onUnreadable?.({ metric: definition.id, column, value });
    return parsed ?? value;
  };
  const fields = numberFields(definition.row.shape);
  if (fields.length === 0) return rows as T[];
  return mapChanged(rows, (row) =>
    row != null && typeof row === "object" ? repairFields(fields, row, parse) : row,
  );
}

const parseOrKeep: Parse = (value) =>
  (typeof value === "string" ? parseNumber(value, false) : undefined) ?? value;

/** A row of a `compare` answer. No metric has a `key` column. */
function isComparisonRow(row: unknown): boolean {
  return row != null && typeof row === "object" && "key" in row && "previous" in row;
}

/** The schema of everything in an answer except the metric's own rows. */
function envelopeOf(answer: Record<string, unknown>): z.ZodType | undefined {
  if ("sql" in answer && "params" in answer) return queryPlanSchema;
  if ("reading" in answer) {
    return answer.kind === "movers" ? moversSummarySchema : digestSchema;
  }
  if ("meta" in answer && "rows" in answer) {
    const { meta } = answer;
    const compared = meta != null && typeof meta === "object" && "basis" in meta;
    return compared ? comparisonResultSchema : digestSchema;
  }
  return undefined;
}

/** `format=table` and `format=summary`, with the rows left to {@link coerceRows}. */
const digestSchema = structuredEnvelopeSchema(z.unknown());

/**
 * What a collector answered for one metric, repaired like {@link coerceRows},
 * whatever its shape: bare rows or a single record, a `format=table` or
 * `format=summary` envelope, a `compare` result, or an `explain` plan.
 */
export function coerceAnswer(
  metric: MetricId | MetricDefinition | undefined,
  answer: unknown,
): unknown {
  const definition = resolveMetric(metric);
  if (definition == null || answer == null || typeof answer !== "object") return answer;
  if (Array.isArray(answer)) {
    return isComparisonRow(answer[0])
      ? mapChanged(answer, (row) => repairValue(comparisonRowSchema, row, parseOrKeep, ""))
      : coerceRows(definition, answer);
  }

  const envelope = envelopeOf(answer as Record<string, unknown>);
  if (envelope == null) return coerceRows(definition, [answer])[0];
  const repaired = repairValue(envelope, answer, parseOrKeep, "") as Record<string, unknown>;
  // The two places that hold the metric's own columns.
  const { rows, record } = repaired;
  if (envelope === digestSchema && Array.isArray(rows)) {
    const coerced = coerceRows(definition, rows);
    return coerced === rows ? repaired : { ...repaired, rows: coerced };
  }
  if (record != null && typeof record === "object") {
    const [coerced] = coerceRows(definition, [record]);
    return coerced === record ? repaired : { ...repaired, record: coerced };
  }
  return repaired;
}
