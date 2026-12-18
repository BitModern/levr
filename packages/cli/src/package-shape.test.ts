import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..');

const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
  name: string;
  bin: Record<string, string>;
};

/**
 * `npx @levr-one/cli <cmd>` — the form used throughout both READMEs and the
 * CI snippets — resolves to a bin by npm's rules in
 * libnpmexec/lib/get-bin-from-manifest.js:
 *
 *   1. exactly one distinct bin target  -> use it, whatever it is named
 *   2. else a bin named after the UNSCOPED package name -> use that
 *   3. else throw "could not determine executable to run"
 *
 * We publish as `@levr-one/cli`, whose unscoped name is `cli`, and our bin is
 * named `levr`. So rule 2 can never save us: we depend entirely on rule 1.
 *
 * Adding a second bin with a different target would therefore break every
 * documented `npx @levr-one/cli …` invocation at once — for users, not at
 * build time. Verified against npm 10.8.2, 10.9.8, 11.16.0 and 12.0.1.
 *
 * If you genuinely need a second bin, the docs must move to the explicit
 * `npx -p @levr-one/cli levr …` form first.
 */
describe('published package shape', () => {
  it('declares exactly one bin target so `npx @levr-one/cli` can resolve it', () => {
    const targets = new Set(Object.values(pkg.bin));

    expect(targets.size).toBe(1);
  });

  it('names that bin `levr`', () => {
    expect(Object.keys(pkg.bin)).toEqual(['levr']);
  });

  // Belt and braces: if a future rename ever makes the unscoped package name
  // match a bin key, rule 2 would start covering us and the constraint above
  // could be relaxed deliberately rather than by accident.
  it('cannot rely on npm rule 2 — the unscoped name is not a bin key', () => {
    const unscoped = pkg.name.replace(/^@[^/]+\//, '');

    expect(unscoped).toBe('cli');
    expect(Object.keys(pkg.bin)).not.toContain(unscoped);
  });
});

/**
 * internal D9 (internal, R1 C31) — the packed CLI installs clean and ships
 * none of the heavy proof-video dependencies.
 *
 * `levr proof` bundles `@levr/proof-video/renderer`, the narrow entry that
 * renders with ffmpeg. The rest of that package pulls in a local speech
 * model (kokoro-js), a cloud SDK (@aws-sdk), the React video renderer
 * (remotion) and MLX model runtimes; none of them may reach the published
 * bundle or its install tree.
 *
 * The test builds the bundle, stages it the way the export does (the
 * bundled `@levr/*` and `@levr-one/sdk` stripped from the manifest:
 * scripts/export/levr.mjs rewriteManifest), packs it, installs the tarball
 * into an empty directory from the public registry and runs
 * `levr proof --help`. It needs the registry: with no network it fails,
 * never skips.
 */
const HEAVY_DEPENDENCIES: readonly { name: string; pattern: RegExp }[] = [
  { name: 'kokoro-js', pattern: /kokoro-js/i },
  { name: '@aws-sdk', pattern: /@aws-sdk/i },
  { name: 'remotion', pattern: /remotion/i },
  // As a token: minified identifiers such as `Mlx` are not MLX code.
  { name: 'mlx', pattern: /(?<![A-Za-z0-9])mlx(?![A-Za-z0-9])/i },
];

/** npm/yarn/git variables of the parent process must not steer the child. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(npm_|NPM_|YARN_|GIT_|BERRY_|PROJECT_CWD|INIT_CWD)/.test(k)) continue;
    env[k] = v;
  }
  return env;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

describe('packed CLI (internal)', () => {
  it('installs clean, runs `levr proof --help`, and carries no kokoro-js, @aws-sdk, remotion or mlx code', () => {
    const work = mkdtempSync(join(tmpdir(), 'levr-packed-cli-'));
    try {
      execFileSync('yarn', ['build'], { cwd: pkgDir, stdio: 'pipe' });

      // Stage exactly what `files` publishes, with the export's manifest.
      const stage = join(work, 'stage');
      mkdirSync(stage);
      cpSync(join(pkgDir, 'dist'), join(stage, 'dist'), { recursive: true });
      cpSync(join(pkgDir, 'README.md'), join(stage, 'README.md'));
      const manifest = JSON.parse(
        readFileSync(join(pkgDir, 'package.json'), 'utf8'),
      ) as Record<string, unknown> & { dependencies?: Record<string, string> };
      const bundled = /^(@testlm\/|@levr\/sdk$)/;
      manifest.dependencies = Object.fromEntries(
        Object.entries(manifest.dependencies ?? {}).filter(
          ([name]) => !bundled.test(name),
        ),
      );
      delete manifest['devDependencies'];
      delete manifest['scripts'];
      writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest));

      const packed = JSON.parse(
        execFileSync('npm', ['pack', '--json', '--pack-destination', work], {
          cwd: stage,
          env: cleanEnv(),
          encoding: 'utf8',
        }),
      ) as { filename: string; files: { path: string }[] }[];
      const tarball = join(work, packed[0]!.filename);
      const packedFiles = packed[0]!.files.map((f) => f.path);
      expect(packedFiles).toContain('dist/cli.js');

      // No heavy dependency in any packed file, by name or by content.
      for (const file of packedFiles) {
        const text = readFileSync(join(stage, file), 'utf8');
        for (const heavy of HEAVY_DEPENDENCIES) {
          expect(
            heavy.pattern.test(file) || heavy.pattern.test(text),
            `${file} carries ${heavy.name}`,
          ).toBe(false);
        }
      }

      // A clean install from the tarball alone.
      const install = join(work, 'install');
      mkdirSync(install);
      writeFileSync(
        join(install, 'package.json'),
        JSON.stringify({ name: 'levr-cli-clean-install', private: true }),
      );
      execFileSync(
        'npm',
        [
          'install',
          '--no-audit',
          '--no-fund',
          '--no-package-lock',
          '--ignore-scripts',
          tarball,
        ],
        { cwd: install, env: cleanEnv(), stdio: 'pipe' },
      );
      const modules = join(install, 'node_modules');
      expect(existsSync(join(modules, 'kokoro-js'))).toBe(false);
      expect(existsSync(join(modules, '@aws-sdk'))).toBe(false);
      expect(existsSync(join(modules, 'remotion'))).toBe(false);
      expect(
        readdirSync(modules).filter((d) =>
          HEAVY_DEPENDENCIES[3]!.pattern.test(d),
        ),
      ).toEqual([]);

      const installed = join(modules, ...pkg.name.split('/'));
      const help = execFileSync(
        process.execPath,
        [join(installed, 'dist', 'cli.js'), 'proof', '--help'],
        { cwd: install, env: cleanEnv(), encoding: 'utf8' },
      );
      for (const command of [
        'start',
        'approve-script',
        'voice',
        'capture',
        'render',
        'review',
        'approve',
        'publish',
      ]) {
        expect(help).toContain(command);
      }

      // The installed tree: the CLI's own files, again by content.
      for (const file of filesUnder(join(installed, 'dist'))) {
        const text = readFileSync(file, 'utf8');
        for (const heavy of HEAVY_DEPENDENCIES) {
          expect(
            heavy.pattern.test(text),
            `${file} carries ${heavy.name}`,
          ).toBe(false);
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 600_000);
});
