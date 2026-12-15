import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCommand,
  buildRouteMap,
  type Command,
  type CommandContext,
  type RouteMap,
} from '@stricli/core';
import { describe, expect, it } from 'vitest';
import { app } from './app.js';

/**
 * [issue:internal] The help page `cli/levr-command-reference.mdx` lists
 * every command. This walks the real stricli route tree, so a command added
 * to `app.ts` without a line on that page fails here.
 */
const REFERENCE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../help-content/docs/cli/levr-command-reference.mdx',
);

/** A route map or a command: what stricli routes a word to. */
type RoutingTarget<C extends CommandContext> = Command<C> | RouteMap<C>;

/** Every visible route path under `target`: route maps and their commands. */
function commandPaths<C extends CommandContext>(
  target: RoutingTarget<C>,
  prefix: readonly string[] = [],
): string[] {
  if (!('getAllEntries' in target)) return [prefix.join(' ')];
  const out: string[] = prefix.length > 0 ? [prefix.join(' ')] : [];
  for (const entry of target.getAllEntries()) {
    if (entry.hidden) continue;
    out.push(...commandPaths(entry.target, [...prefix, entry.name.original]));
  }
  return out;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The paths the page never writes as `levr <path>`. A path must not be
 * followed by a word character or a dash, so `levr gates set` is not found
 * inside `levr gates set-issue`.
 */
function missingFromReference(paths: readonly string[], mdx: string): string[] {
  return paths.filter(
    (path) => !new RegExp(`levr ${escapeRegExp(path)}(?![\\w-])`).test(mdx),
  );
}

describe('levr command reference page', () => {
  const mdx = readFileSync(REFERENCE_PATH, 'utf-8');
  const paths = commandPaths(app.root);

  it('command reference lists every command and subcommand of the CLI', () => {
    // A floor against a walker that silently finds nothing.
    expect(paths).toEqual(
      expect.arrayContaining([
        'mcp',
        'mcp add',
        'gates',
        'gates bindings',
        'gates bindings set',
        'push',
        'completion',
      ]),
    );
    expect(paths.length).toBeGreaterThan(40);
    expect(missingFromReference(paths, mdx)).toEqual([]);
  });

  it('command reference lists every command: a command without a doc line is reported', () => {
    const noop = buildCommand({
      docs: { brief: 'test' },
      parameters: {},
      func: () => {},
    });
    const tree = buildRouteMap({
      routes: {
        gates: buildRouteMap({
          routes: { set: noop, 'set-issue': noop },
          docs: { brief: 'test' },
        }),
        brandnew: noop,
      },
      docs: { brief: 'test' },
    });
    expect(
      missingFromReference(
        commandPaths(tree),
        'Run `levr gates` or `levr gates set-issue`.',
      ),
    ).toEqual(['gates set', 'brandnew']);
  });
});
