/**
 * Pure column-mapping helpers for `levr import` (internal; internal D8),
 * separated from the handler so the override, saved-file and session-shape
 * logic is unit-testable without a TTY.
 *
 * A mapping is `file column → target key | null`, the shape
 * `POST /v1/import/:entity/mapping-proposals` proposes and an import session
 * takes. The valid target keys come from the server
 * (`GET /v1/import/:entity/targets`), never from a list kept here.
 */

import {
  MappingFileError,
  mappingFileColumnOverrides,
  mergeMappingFileValues,
  parseMappingFile,
} from '@levr/shared';
import type { MappingFile, MappingFileOptions } from '@levr/shared';
import { resolveEncodingLabel } from '@levr/tabular/read';

export type ColumnMapping = Record<string, string | null>;

export interface MapOverride {
  column: string;
  target: string | null;
  /** `labels:prefix`: each value becomes the label `prefix:value` (tests). */
  labelPrefix?: string;
}

/** One field an import maps onto (the server's TargetSchema field). */
export interface MappingTarget {
  key: string;
  required?: boolean;
  prefix?: boolean;
}

/**
 * Parse a --map value: "Source Column=target", "Source Column=" (drop),
 * or "Source Column=labels:prefix" (import-as-labels).
 */
export function parseMapFlag(pair: string): MapOverride {
  const separator = pair.indexOf('=');
  if (separator <= 0) {
    throw new Error(
      `Invalid --map "${pair}" — expected "Source Column=target_field" (or "Source Column=" to drop, or "Source Column=labels:prefix" to import values as prefixed labels).`,
    );
  }
  const column = pair.slice(0, separator).trim();
  const raw = pair.slice(separator + 1).trim();
  if (raw === '') return { column, target: null };
  if (raw.startsWith('labels:')) {
    const labelPrefix = raw.slice('labels:'.length).trim();
    if (!labelPrefix) {
      throw new Error(
        `Invalid --map "${pair}" — "labels:" needs a prefix (e.g. "State=labels:state").`,
      );
    }
    return { column, target: 'labels', labelPrefix };
  }
  return { column, target: raw };
}

/** True when `target` is a field key, or a prefix field's `key:rest` / `key.rest`. */
export function isKnownTarget(
  target: string,
  fields: readonly MappingTarget[],
): boolean {
  return fields.some(
    (f) =>
      f.key === target ||
      (f.prefix === true &&
        (target.startsWith(`${f.key}:`) || target.startsWith(`${f.key}.`))),
  );
}

/** Refuse an override whose target the entity does not have. */
export function assertKnownTargets(
  overrides: readonly MapOverride[],
  fields: readonly MappingTarget[],
): void {
  if (fields.length === 0) return;
  for (const o of overrides) {
    if (o.target !== null && !isKnownTarget(o.target, fields)) {
      throw new Error(
        `Invalid --map target "${o.target}". Valid targets: ${fields.map((f) => f.key).join(', ')}.`,
      );
    }
  }
}

/** Apply overrides (--map, --mapping-file) onto the proposed mapping. */
export function applyOverrides(
  mapping: ColumnMapping,
  overrides: readonly MapOverride[],
): ColumnMapping {
  const result: ColumnMapping = { ...mapping };
  for (const override of overrides) {
    if (!Object.prototype.hasOwnProperty.call(result, override.column)) {
      throw new Error(
        `--map column "${override.column}" not found in the file. Columns: ${Object.keys(
          result,
        ).join(', ')}`,
      );
    }
    result[override.column] = override.target;
  }
  return result;
}

/** The label prefixes the overrides carry, by column. */
export function labelPrefixesOf(
  overrides: readonly MapOverride[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of overrides) {
    if (o.labelPrefix) out[o.column] = o.labelPrefix;
    else delete out[o.column];
  }
  return out;
}

/** Required targets no column covers. */
export function missingRequired(
  mapping: ColumnMapping,
  fields: readonly MappingTarget[],
): string[] {
  const covered = new Set(Object.values(mapping).filter(Boolean));
  return fields
    .filter((f) => f.required && !covered.has(f.key))
    .map((f) => f.key);
}

/** A mapping file written by --save-mapping (column AND value mapping). */
export interface SavedMapping {
  mapping: ColumnMapping;
  value_map: Record<string, unknown> | null;
  label_prefixes?: Record<string, string>;
}

/**
 * Read a --mapping-file: the current `{ mapping, value_map }` object, or the
 * run-1 array of `{ column, target }` (column mapping only).
 */
export function readSavedMapping(text: string): {
  overrides: MapOverride[];
  value_map: Record<string, unknown> | null;
} {
  const parsed: unknown = JSON.parse(text);
  if (Array.isArray(parsed)) {
    return {
      overrides: parsed.map((entry) => {
        const e = entry as {
          column?: unknown;
          target?: unknown;
          labelPrefix?: unknown;
        };
        if (typeof e.column !== 'string') {
          throw new Error('Invalid mapping file: every entry needs a column.');
        }
        return {
          column: e.column,
          target: typeof e.target === 'string' ? e.target : null,
          ...(typeof e.labelPrefix === 'string'
            ? { labelPrefix: e.labelPrefix }
            : {}),
        };
      }),
      value_map: null,
    };
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Invalid mapping file: expected a JSON object or array.');
  }
  const saved = parsed as Partial<SavedMapping>;
  const mapping = saved.mapping ?? {};
  const prefixes = saved.label_prefixes ?? {};
  return {
    overrides: Object.entries(mapping).map(([column, target]) => ({
      column,
      target: typeof target === 'string' ? target : null,
      ...(prefixes[column] ? { labelPrefix: prefixes[column] } : {}),
    })),
    value_map:
      saved.value_map && typeof saved.value_map === 'object'
        ? saved.value_map
        : null,
  };
}

/** The --save-mapping file body. */
export function serializeMapping(saved: SavedMapping): string {
  return `${JSON.stringify(saved, null, 2)}\n`;
}

/**
 * The mapping an import session takes. A test import with `labels:prefix`
 * columns is sent in the test adapter's column-list form, which carries the
 * prefix; every other mapping is sent as the plain record.
 */
export function sessionMapping(
  entity: string,
  mapping: ColumnMapping,
  labelPrefixes: Record<string, string>,
): Record<string, unknown> {
  if (entity !== 'test' || Object.keys(labelPrefixes).length === 0) {
    return { ...mapping };
  }
  return {
    columns: Object.entries(mapping).map(([originalName, target]) => ({
      originalName,
      targetProperty: target,
      matchType: target ? 'manual' : 'unmapped',
      confidence: target ? 1 : 0,
      ...(labelPrefixes[originalName]
        ? { labelPrefix: labelPrefixes[originalName] }
        : {}),
    })),
  };
}

/**
 * A --value-map file: `{ <field>: { <file value>: <name or id> } }`, e.g.
 * `{ "status": { "ok": "Passed" }, "environment": { "stg": "Staging" } }`.
 */
export function parseValueMap(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'Invalid --value-map file: expected { "<field>": { "<file value>": "<name or id>" } }.',
    );
  }
  for (const [field, values] of Object.entries(parsed)) {
    if (
      values === null ||
      typeof values !== 'object' ||
      Array.isArray(values)
    ) {
      throw new Error(
        `Invalid --value-map file: "${field}" must map file values to names or ids.`,
      );
    }
  }
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// The mapping file (internal): `@levr/shared` mappingFileSchema, as YAML or
// JSON. Only what auto-detection cannot work out: column overrides, value
// maps and file options.
// ---------------------------------------------------------------------------

/** A --mapping-file, read and validated. */
export interface LoadedMappingFile {
  /** Column overrides, applied under --map (which wins). */
  overrides: MapOverride[];
  value_map: Record<string, unknown> | null;
  /** The file's options (`{}` for the legacy --save-mapping JSON). */
  options: MappingFileOptions;
  /** The validated file as written (null for a legacy one): sent as-is
   *  as `mapping_file` where the server reads the file (a Google Sheet). */
  file: MappingFile | null;
}

/** True for a .yaml / .yml path. */
export function isYamlPath(path: string): boolean {
  return /\.ya?ml$/i.test(path);
}

/**
 * The legacy forms `--save-mapping` wrote before the mapping file: the
 * run-1 array of `{ column, target }`, or `{ mapping, value_map,
 * label_prefixes? }`. Recognised only when none of the mapping file's own
 * keys is present, so a typo in a new file is never read as a legacy one.
 */
function isLegacySavedMapping(parsed: unknown): boolean {
  if (Array.isArray(parsed)) return true;
  if (parsed === null || typeof parsed !== 'object') return false;
  const keys = Object.keys(parsed);
  return (
    keys.includes('mapping') &&
    keys.every((k) => ['mapping', 'value_map', 'label_prefixes'].includes(k))
  );
}

/**
 * Parse and validate a --mapping-file. `.yaml` / `.yml` is YAML (the core
 * schema: `~` is null, no dates); anything else is JSON. Strict: an unknown
 * key anywhere, or an encoding the readers do not know, throws with every
 * problem listed.
 */
export async function loadMappingFile(
  path: string,
  text: string,
): Promise<LoadedMappingFile> {
  let parsed: unknown;
  try {
    if (isYamlPath(path)) {
      const { load, CORE_SCHEMA } = await import('js-yaml');
      parsed = load(text, { schema: CORE_SCHEMA, filename: path });
    } else {
      parsed = JSON.parse(text);
    }
  } catch (err) {
    throw new Error(
      `Cannot read the mapping file ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!isYamlPath(path) && isLegacySavedMapping(parsed)) {
    const legacy = readSavedMapping(text);
    return {
      overrides: legacy.overrides,
      value_map: legacy.value_map,
      options: {},
      file: null,
    };
  }
  let file: MappingFile;
  try {
    file = parseMappingFile(parsed, { resolveEncoding: resolveEncodingLabel });
  } catch (err) {
    if (err instanceof MappingFileError) {
      throw new Error(`${path}: ${err.message}`);
    }
    throw err;
  }
  const overrides: MapOverride[] = mappingFileColumnOverrides(file);
  // The parent-suite option names a column: it maps to the test import's
  // parent-folder target unless `columns` says otherwise.
  const parent = file.options?.parent_suite_column;
  if (parent && !overrides.some((o) => o.column === parent)) {
    overrides.push({ column: parent, target: PARENT_FOLDER_TARGET });
  }
  return {
    overrides,
    value_map: mergeMappingFileValues(file, null),
    options: file.options ?? {},
    file,
  };
}

/** The test import target a `parent_suite_column` maps to. */
export const PARENT_FOLDER_TARGET = 'folder_parent';

/**
 * Drop the mapping-file overrides whose column the file being imported does
 * not have (a mapping file is reusable across one tool's exports), naming
 * them. --map overrides are never dropped: `applyOverrides` refuses those.
 */
export function presentOverrides(
  mapping: ColumnMapping,
  overrides: readonly MapOverride[],
): { overrides: MapOverride[]; absent: string[] } {
  const present: MapOverride[] = [];
  const absent: string[] = [];
  for (const o of overrides) {
    if (Object.prototype.hasOwnProperty.call(mapping, o.column))
      present.push(o);
    else absent.push(o.column);
  }
  return { overrides: present, absent };
}

/**
 * The mapping file --save-mapping writes: only what differs from the
 * server's proposal (the columns the user or a mapping file changed), the
 * value map, and the options in force. Re-importing with it reproduces the
 * confirmed mapping.
 */
export function buildMappingFile(input: {
  proposal: ColumnMapping;
  confirmed: ColumnMapping;
  labelPrefixes: Record<string, string>;
  valueMap: Record<string, unknown> | null;
  options: MappingFileOptions;
}): MappingFile {
  const columns: Record<string, string | null> = {};
  for (const [column, target] of Object.entries(input.confirmed)) {
    const prefix = input.labelPrefixes[column];
    const wanted = prefix ? `labels:${prefix}` : target;
    if (prefix || (input.proposal[column] ?? null) !== target) {
      columns[column] = wanted;
    }
  }
  const values: Record<string, Record<string, string>> = {};
  for (const [field, map] of Object.entries(input.valueMap ?? {})) {
    if (map === null || typeof map !== 'object' || Array.isArray(map)) continue;
    const entries = Object.entries(map as Record<string, unknown>).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    );
    if (entries.length > 0) values[field] = Object.fromEntries(entries);
  }
  return {
    ...(Object.keys(columns).length > 0 ? { columns } : {}),
    ...(Object.keys(values).length > 0 ? { values } : {}),
    ...(Object.keys(input.options).length > 0
      ? { options: input.options }
      : {}),
  };
}

/** The --save-mapping body: YAML for a .yaml / .yml path, else JSON. */
export async function serializeMappingFile(
  file: MappingFile,
  path: string,
): Promise<string> {
  if (isYamlPath(path)) {
    const { dump } = await import('js-yaml');
    return dump(file, {
      schema: (await import('js-yaml')).CORE_SCHEMA,
      lineWidth: -1,
    });
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}
