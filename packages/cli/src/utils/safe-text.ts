/**
 * [issue:internal] Server text made safe to print on a terminal: every C0
 * and C1 control character (ESC, CR, BEL, tab, newline, ...) and DEL is
 * shown escaped as `\uXXXX`, so a value any workspace member can author (a
 * gate name, an advisory reason) can never move the cursor, erase a line or
 * hide the output around it.
 *
 * Review internal: the invisible Unicode format characters that reorder or
 * hide text (Trojan Source) are escaped the same way: the zero-width and
 * directional marks U+200B-U+200F, the bidi embeddings and overrides
 * U+202A-U+202E, the word joiner, invisible operators and bidi isolates
 * U+2060-U+2069, the Arabic letter mark U+061C and the BOM U+FEFF. A line
 * printed as a command to copy then reads exactly as it would run.
 *
 * Review internal: the rule is by Unicode property, so no invisible
 * character is missed: every control (Cc), every format character (Cf:
 * the soft hyphen U+00AD, the tag characters U+E0000-U+E007F, U+180E,
 * U+206A-U+206F, U+FFF9-U+FFFB and the marks above), and the line and
 * paragraph separators U+2028/U+2029 (Zl, Zp). A character past U+FFFF is
 * shown as `\u{XXXXX}`. Every other character is kept as it is.
 */
const MUST_ESCAPE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]$/u;

function escaped(code: number): string {
  return code > 0xffff
    ? `\\u{${code.toString(16)}}`
    : `\\u${code.toString(16).padStart(4, '0')}`;
}

export function safeText(value: string): string {
  let out = '';
  for (const c of value) {
    out += MUST_ESCAPE.test(c) ? escaped(c.codePointAt(0) ?? 0) : c;
  }
  return out;
}
