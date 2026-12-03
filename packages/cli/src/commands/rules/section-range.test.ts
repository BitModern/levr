/**
 * internal: the one heading and section scan `levr rules write` and
 * `levr rules import` share.
 */
import { describe, expect, it } from 'vitest';

import { headingsOf, sectionName, sectionRange } from './section-range.js';

const FILE = [
  '# Project', // 0
  '', // 1
  '## Lessons', // 2
  '', // 3
  '- one', // 4
  '', // 5
  '### Detail', // 6
  '', // 7
  '- two', // 8
  '', // 9
  '## Next', // 10
  '', // 11
].join('\n');

describe('a backtick line that opens no fence (internal)', () => {
  it('a ```foo``` line is an inline span, not a fence: later headings count', () => {
    const text = [
      '# Project', // 0
      '```foo``` is inline code', // 1
      '## Lessons', // 2
      '- one', // 3
      '## Next', // 4
    ].join('\n');
    expect(headingsOf(text.split('\n')).map((h) => h.index)).toEqual([0, 2, 4]);
    expect(sectionRange(text, 'Lessons')?.endLine).toBe(4);
  });

  it('a tilde fence may carry backticks in its info string', () => {
    const lines = ['~~~ `x`', '# code', '~~~', '# Real'];
    expect(headingsOf(lines).map((h) => h.index)).toEqual([3]);
  });
});

describe('sectionRange', () => {
  it('runs from its heading to the next heading of its level, subsections included', () => {
    const r = sectionRange(FILE, 'Lessons');
    expect(r?.heading).toEqual({ index: 2, level: 2, text: 'Lessons' });
    expect(r?.endLine).toBe(10);
    expect(FILE.slice(r?.start, r?.end)).toBe(
      '## Lessons\n\n- one\n\n### Detail\n\n- two\n\n',
    );
  });

  it('the last section runs to the end of the text', () => {
    const r = sectionRange(FILE, 'Next');
    expect(r?.endLine).toBe(12);
    expect(FILE.slice(r?.start, r?.end)).toBe('## Next\n');
    expect(r?.end).toBe(FILE.length);
  });

  it('matches case-insensitively and ignores a leading # run', () => {
    expect(sectionRange(FILE, '## lessons')?.heading.index).toBe(2);
    expect(sectionRange(FILE, '  #Lessons ')?.heading.index).toBe(2);
    expect(sectionName('### Lessons Learned (stubs) ')).toBe(
      'Lessons Learned (stubs)',
    );
  });

  it('a missing or empty name is null', () => {
    expect(sectionRange(FILE, 'Nope')).toBeNull();
    expect(sectionRange(FILE, '##')).toBeNull();
  });
});

describe('headingsOf', () => {
  it('a fence closes only on a bare run of its own character, never on one with an info string', () => {
    const lines = [
      '```md',
      '```ts',
      '## Inside',
      '```',
      '## Outside',
      '~~~',
      '```',
      '## Also inside',
      '~~~~',
      '## After',
    ];
    expect(headingsOf(lines).map((h) => h.text)).toEqual(['Outside', 'After']);
  });

  it('drops closing #s and reads CRLF lines', () => {
    expect(headingsOf(['## Title ##\r', '#'])).toEqual([
      { index: 0, level: 2, text: 'Title' },
      { index: 1, level: 1, text: '' },
    ]);
  });
});
