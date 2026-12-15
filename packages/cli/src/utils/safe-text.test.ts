import { describe, expect, it } from 'vitest';

import { safeText } from './safe-text';

describe('safeText', () => {
  it('escapes ESC, CR, newline, DEL and a C1 control', () => {
    expect(safeText('a\u001b[2Kb')).toBe('a\\u001b[2Kb');
    expect(safeText('x\ry\nz')).toBe('x\\u000dy\\u000az');
    expect(safeText('\u007f\u009b')).toBe('\\u007f\\u009b');
  });

  // Review internal — Trojan Source: bidi controls and zero-width
  // characters reorder or hide text in a line a person copies and runs.
  it.each([
    ['zero-width space', '​', '\\u200b'],
    ['zero-width joiner', '‍', '\\u200d'],
    ['right-to-left mark', '‏', '\\u200f'],
    ['left-to-right embedding', '‪', '\\u202a'],
    ['right-to-left override', '‮', '\\u202e'],
    ['word joiner', '⁠', '\\u2060'],
    ['left-to-right isolate', '⁦', '\\u2066'],
    ['pop directional isolate', '⁩', '\\u2069'],
    ['Arabic letter mark', '؜', '\\u061c'],
    ['byte order mark', '﻿', '\\ufeff'],
  ])('escapes a %s', (_name, char, escaped) => {
    expect(safeText(`internal${char}2`)).toBe(`internal${escaped}2`);
  });

  // Review internal: by property, so the rest of the invisible
  // characters are escaped too.
  it.each([
    ['tag letter A', '\u{E0041}', '\\u{e0041}'],
    ['cancel tag', '\u{E007F}', '\\u{e007f}'],
    ['language tag', '\u{E0001}', '\\u{e0001}'],
    ['line separator', '\u2028', '\\u2028'],
    ['paragraph separator', '\u2029', '\\u2029'],
    ['soft hyphen', '\u00AD', '\\u00ad'],
    ['Mongolian vowel separator', '\u180E', '\\u180e'],
    ['inhibit symmetric swapping', '\u206A', '\\u206a'],
    ['interlinear annotation anchor', '\uFFF9', '\\ufff9'],
  ])('escapes a %s', (_name, char, shown) => {
    expect(safeText(`internal${char}2`)).toBe(`internal${shown}2`);
  });

  it('keeps the visible characters next to the escaped ones', () => {
    expect(safeText(' \u2010 \u00AC \u00AE \u{E0100}')).toBe(
      ' \u2010 \u00AC \u00AE \u{E0100}',
    );
  });

  it('keeps printable text, unicode and astral characters included, as it is', () => {
    expect(safeText('Parser unit test — ✓ ü 😀')).toBe(
      'Parser unit test — ✓ ü 😀',
    );
  });
});
