/**
 * Every `levr import` / `levr export` command the server, MCP and the
 * browser print (USE_CLI, built by the shared `buildCliCommand`) must parse
 * with THIS CLI's real flag definitions (internal). The dependency runs
 * CLI → @levr/tabular, so the check lives here: the tabular package never
 * imports CLI code.
 */
import { describe, it, expect } from 'vitest';
import {
  TABULAR_FORMATS,
  TRANSFER_ENTITIES,
  buildCliCommand,
} from '@levr/tabular/formats';
import type { BuildCliCommandOptions } from '@levr/tabular/formats';
import { exportCommand } from './export.js';
import { importCommand } from './import.js';

interface FlagDef {
  kind: string;
  values?: readonly string[];
}

/** Split a POSIX command line built by `shellQuote` back into words. */
function shellWords(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) throw new Error(`unterminated quote in ${line}`);
      word += line.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (ch === '\\') {
      word += line[++i] ?? '';
      inWord = true;
    } else if (ch === ' ') {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

/** Assert every flag in `line` is declared by the command, with a valid value. */
function assertParses(line: string): void {
  const words = shellWords(line);
  expect(words[0]).toBe('levr');
  const direction = words[1];
  const command = direction === 'export' ? exportCommand : importCommand;
  const defs = command.parameters.flags as unknown as Record<string, FlagDef>;
  let i = direction === 'import' ? 3 : 2; // an import's file is positional
  while (i < words.length) {
    const word = words[i]!;
    expect(word, `${line}: expected a flag at ${word}`).toMatch(/^--/);
    const name = word.slice(2);
    const def = defs[name];
    expect(def, `${line}: levr ${direction} has no --${name}`).toBeDefined();
    if (def!.kind === 'boolean') {
      i += 1;
      continue;
    }
    const value = words[i + 1];
    expect(value, `${line}: --${name} needs a value`).toBeDefined();
    expect(value!.startsWith('--'), `${line}: --${name} needs a value`).toBe(
      false,
    );
    if (def!.kind === 'enum') {
      expect(def!.values, `${line}: --${name} ${value}`).toContain(value);
    }
    i += 2;
  }
}

const EXPORT_SELECTIONS: Array<Partial<BuildCliCommandOptions>> = [
  {},
  { ids: ['01a0', '01a1'] },
  { filter: { team_id: 't1', priority: '$in:1,2' }, include_descendants: true },
  { run: 'TR-12', data_set: '01a1' },
  { out: "Bob's issues.xlsx" },
];

describe('the CLI hand-off (buildCliCommand) parses with the real flags', () => {
  it('every export, for every entity, format and selection', () => {
    for (const entity of TRANSFER_ENTITIES) {
      for (const format of [undefined, ...TABULAR_FORMATS]) {
        for (const selection of EXPORT_SELECTIONS) {
          assertParses(
            buildCliCommand({
              direction: 'export',
              entity,
              ...(format ? { format } : {}),
              ...selection,
            }),
          );
        }
      }
    }
  });

  it('every import, for every entity and format', () => {
    for (const entity of TRANSFER_ENTITIES) {
      for (const format of [undefined, ...TABULAR_FORMATS]) {
        assertParses(
          buildCliCommand({
            direction: 'import',
            entity,
            file: './rows file.csv',
            ...(format ? { format } : {}),
            team_key: 'ENG',
            source: 'jira:ENG',
            run: 'TR-1',
            data_set: '01a1',
            data_set_name: 'Login matrix',
            key_column: 'case id',
            match_by_title: true,
          }),
        );
      }
    }
  });

  it('a Sheets export is never handed off with a Sheets target', () => {
    for (const entity of TRANSFER_ENTITIES) {
      const words = shellWords(
        buildCliCommand({ direction: 'export', entity, format: 'sheets' }),
      );
      expect(words).not.toContain('sheets');
      expect(words.some((w) => w.startsWith('--sheets'))).toBe(false);
      expect(words.slice(-4)).toEqual([
        '--format',
        'xlsx',
        '--out',
        `${entity}s.xlsx`,
      ]);
    }
  });
});
