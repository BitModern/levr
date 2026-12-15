import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { BINDING_HELP_URL } from './gateFileHandler.js';

/**
 * [issue:internal] review internal: `levr gates deploy` prints
 * BINDING_HELP_URL for an unconfigured gate. Its host is the public docs
 * site, its path a help-content page slug and its anchor a heading on that
 * page: renaming either the page or the heading fails here, not in a
 * person's terminal.
 */
const DOCS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../help-content/docs',
);

/** The anchor a docs heading gets: lower case, punctuation dropped, spaces to dashes. */
function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

describe('BINDING_HELP_URL', () => {
  const url = new URL(BINDING_HELP_URL);
  const page = resolve(DOCS, `${url.pathname.replace(/^\//, '')}.mdx`);

  it('is on the public docs host', () => {
    expect(url.origin).toBe('https://doc.levr.one');
  });

  it('names a help-content page that exists', () => {
    expect(existsSync(page), page).toBe(true);
  });

  it('its anchor is a heading on that page', () => {
    const anchors = readFileSync(page, 'utf8')
      .split('\n')
      .filter((l) => /^#{2,6}\s/.test(l))
      .map((l) => headingSlug(l.replace(/^#+\s*/, '')));
    expect(anchors).toContain(url.hash.slice(1));
  });

  it('headingSlug matches the docs site anchors', () => {
    expect(headingSlug('Binding your toolchain')).toBe(
      'binding-your-toolchain',
    );
    expect(headingSlug('Declaring a gate `not applicable`')).toBe(
      'declaring-a-gate-not-applicable',
    );
  });
});
