import { describe, it, expect } from 'vitest';
import {
  PARENT_FOLDER_TARGET,
  applyOverrides,
  assertKnownTargets,
  buildMappingFile,
  loadMappingFile,
  presentOverrides,
  serializeMappingFile,
  labelPrefixesOf,
  missingRequired,
  parseMapFlag,
  parseValueMap,
  readSavedMapping,
  serializeMapping,
  sessionMapping,
} from './import-mapping.js';

const FIELDS = [
  { key: 'test_name', required: true },
  { key: 'steps' },
  { key: 'labels' },
  { key: 'custom', prefix: true },
];

describe('levr import — mapping helpers', () => {
  describe('parseMapFlag', () => {
    it('parses "Source Column=target"', () => {
      expect(parseMapFlag('Title=test_name')).toEqual({
        column: 'Title',
        target: 'test_name',
      });
    });

    it('parses a trailing "=" as an explicit drop', () => {
      expect(parseMapFlag('QA Notes=')).toEqual({
        column: 'QA Notes',
        target: null,
      });
    });

    it('parses "labels:prefix" as an import-as-labels override', () => {
      expect(parseMapFlag('State=labels:state')).toEqual({
        column: 'State',
        target: 'labels',
        labelPrefix: 'state',
      });
    });

    it('rejects "labels:" with no prefix and malformed pairs', () => {
      expect(() => parseMapFlag('State=labels:')).toThrow(/needs a prefix/);
      expect(() => parseMapFlag('no-separator')).toThrow(/--map/);
    });
  });

  it('assertKnownTargets refuses a target the entity does not have, listing the valid ones', () => {
    expect(() =>
      assertKnownTargets([{ column: 'T', target: 'nope' }], FIELDS),
    ).toThrow(/Valid targets: test_name, steps, labels, custom/);
    expect(() =>
      assertKnownTargets(
        [
          { column: 'T', target: 'test_name' },
          { column: 'S', target: 'custom.severity' },
          { column: 'X', target: null },
        ],
        FIELDS,
      ),
    ).not.toThrow();
    // No target list (the read failed): the server is the judge.
    expect(() =>
      assertKnownTargets([{ column: 'T', target: 'nope' }], []),
    ).not.toThrow();
  });

  describe('applyOverrides', () => {
    it('overrides and drops columns without touching the input', () => {
      const proposed = { Title: null, Notes: 'steps' };
      const result = applyOverrides(proposed, [
        { column: 'Title', target: 'test_name' },
        { column: 'Notes', target: null },
      ]);
      expect(result).toEqual({ Title: 'test_name', Notes: null });
      expect(proposed.Title).toBeNull();
    });

    it('fails loudly on a column not present in the file', () => {
      expect(() =>
        applyOverrides({ Title: 'test_name' }, [
          { column: 'Typo', target: null },
        ]),
      ).toThrow(/not found in the file/);
    });
  });

  it('missingRequired reports required targets no column covers', () => {
    expect(missingRequired({ Steps: 'steps' }, FIELDS)).toEqual(['test_name']);
    expect(missingRequired({ T: 'test_name' }, FIELDS)).toEqual([]);
  });

  describe('saved mappings (--save-mapping / --mapping-file)', () => {
    it('round-trips the column AND value mapping', () => {
      const text = serializeMapping({
        mapping: { Title: 'test_name', Junk: null },
        value_map: { status: { ok: 'Passed' } },
        label_prefixes: { State: 'state' },
      });
      const read = readSavedMapping(text);
      expect(read.value_map).toEqual({ status: { ok: 'Passed' } });
      expect(read.overrides).toEqual([
        { column: 'Title', target: 'test_name' },
        { column: 'Junk', target: null },
      ]);
    });

    it('reads the run-1 array form (column mapping only)', () => {
      const read = readSavedMapping(
        JSON.stringify([
          { column: 'Title', target: 'test_name' },
          { column: 'State', target: 'labels', labelPrefix: 'state' },
        ]),
      );
      expect(read.value_map).toBeNull();
      expect(read.overrides).toEqual([
        { column: 'Title', target: 'test_name' },
        { column: 'State', target: 'labels', labelPrefix: 'state' },
      ]);
    });
  });

  describe('sessionMapping', () => {
    it('sends a plain record for every entity without label prefixes', () => {
      expect(sessionMapping('issue', { Summary: 'title' }, {})).toEqual({
        Summary: 'title',
      });
    });

    it('sends the test column list when a labels:prefix column is mapped', () => {
      const overrides = [
        { column: 'Title', target: 'test_name' },
        { column: 'State', target: 'labels', labelPrefix: 'state' },
      ];
      const mapping = sessionMapping(
        'test',
        { Title: 'test_name', State: 'labels' },
        labelPrefixesOf(overrides),
      );
      expect(mapping).toEqual({
        columns: [
          {
            originalName: 'Title',
            targetProperty: 'test_name',
            matchType: 'manual',
            confidence: 1,
          },
          {
            originalName: 'State',
            targetProperty: 'labels',
            matchType: 'manual',
            confidence: 1,
            labelPrefix: 'state',
          },
        ],
      });
    });
  });

  it('parseValueMap takes { field: { value: name } } and refuses anything else', () => {
    expect(
      parseValueMap(
        '{"status":{"ok":"Passed"},"environment":{"stg":"Staging"}}',
      ),
    ).toEqual({ status: { ok: 'Passed' }, environment: { stg: 'Staging' } });
    expect(() => parseValueMap('[]')).toThrow(/--value-map/);
    expect(() => parseValueMap('{"status":"Passed"}')).toThrow(/status/);
  });
});

describe('levr import --mapping-file (YAML / JSON, internal)', () => {
  const YAML = [
    'columns:',
    '  Severity: test_priority',
    '  Component: "labels:component"',
    '  Internal ID: ~',
    'values:',
    '  test_priority: { Blocker: Highest }',
    'options:',
    '  encoding: windows-1251',
    '  key_column: Case ID',
    '  parent_suite_column: Test Suite Parent',
    '',
  ].join('\n');

  it('reads YAML into overrides, a value map and options', async () => {
    const loaded = await loadMappingFile('tq.mapping.yaml', YAML);
    expect(loaded.overrides).toEqual([
      { column: 'Severity', target: 'test_priority' },
      { column: 'Component', target: 'labels', labelPrefix: 'component' },
      { column: 'Internal ID', target: null },
      { column: 'Test Suite Parent', target: PARENT_FOLDER_TARGET },
    ]);
    expect(loaded.value_map).toEqual({ test_priority: { Blocker: 'Highest' } });
    expect(loaded.options).toMatchObject({
      encoding: 'windows-1251',
      key_column: 'Case ID',
    });
  });

  it('reads the same structure as JSON (.json or any other name)', async () => {
    const loaded = await loadMappingFile(
      'm.json',
      JSON.stringify({ columns: { Severity: 'test_priority' } }),
    );
    expect(loaded.overrides).toEqual([
      { column: 'Severity', target: 'test_priority' },
    ]);
  });

  it('still reads the legacy --save-mapping JSON', async () => {
    const loaded = await loadMappingFile(
      'old.json',
      serializeMapping({ mapping: { Title: 'test_name' }, value_map: null }),
    );
    expect(loaded.overrides).toEqual([
      { column: 'Title', target: 'test_name' },
    ]);
    expect(loaded.options).toEqual({});
  });

  it('refuses unknown keys and unknown encodings, naming them', async () => {
    await expect(
      loadMappingFile('m.yml', 'colums:\n  A: test_name\n'),
    ).rejects.toThrow(/Unknown key: colums/);
    await expect(
      loadMappingFile('m.yml', 'options:\n  delimeter: ";"\n'),
    ).rejects.toThrow(/Unknown key in options: delimeter/);
    await expect(
      loadMappingFile('m.yml', 'options:\n  encoding: klingon-8\n'),
    ).rejects.toThrow(/klingon-8/);
    await expect(loadMappingFile('m.yml', 'columns: [')).rejects.toThrow(
      /Cannot read the mapping file/,
    );
  });

  it('skips file columns this file lacks, naming them; --map stays strict', () => {
    const { overrides, absent } = presentOverrides({ A: null, B: null }, [
      { column: 'A', target: 'test_name' },
      { column: 'Z', target: 'steps' },
    ]);
    expect(overrides).toEqual([{ column: 'A', target: 'test_name' }]);
    expect(absent).toEqual(['Z']);
    // --map on top of the file wins.
    expect(
      applyOverrides({ A: null }, [
        ...overrides,
        { column: 'A', target: 'steps' },
      ]),
    ).toEqual({ A: 'steps' });
  });

  it('--save-mapping writes only what differs from the proposal, and reads back', async () => {
    const file = buildMappingFile({
      proposal: { Name: 'test_name', 'Step Description': 'test_description' },
      confirmed: { Name: 'test_name', 'Step Description': 'steps' },
      labelPrefixes: {},
      valueMap: { test_priority: { P1: 'Highest' } },
      options: { encoding: 'macintosh' },
    });
    expect(file).toEqual({
      columns: { 'Step Description': 'steps' },
      values: { test_priority: { P1: 'Highest' } },
      options: { encoding: 'macintosh' },
    });
    const yaml = await serializeMappingFile(file, 'saved.yaml');
    const back = await loadMappingFile('saved.yaml', yaml);
    expect(back.overrides).toEqual([
      { column: 'Step Description', target: 'steps' },
    ]);
    expect(back.options).toEqual({ encoding: 'macintosh' });
    const json = await serializeMappingFile(file, 'saved.json');
    expect(JSON.parse(json)).toEqual(file);
  });
});
