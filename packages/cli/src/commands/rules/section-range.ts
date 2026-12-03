/**
 * The one heading and section scan `levr rules write` and `levr rules import`
 * share (internal D7, internal): both commands must resolve the same
 * `--section` to the same range of the same file.
 */

/** An ATX heading line: its 0-based line index, level and text. */
export interface Heading {
  index: number;
  level: number;
  text: string;
}

/**
 * The ATX headings of `lines`, outside fenced code: a `# comment` line in a
 * fenced shell block is code, not a heading (round 3 F-210). A fence closes
 * only on a bare run of its own character at least as long as the opening
 * one: a line such as "```ts" inside a fence is code, never its close.
 */
export function headingsOf(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    if (fence) {
      const close = new RegExp(
        `^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`,
      );
      if (close.test(line)) fence = null;
      return;
    }
    // A backtick fence's info string may not contain a backtick (CommonMark):
    // a line such as "```foo```" is an inline span, never a fence (internal).
    const open = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/.exec(line);
    if (open) {
      fence = (open[1] ?? open[2]) as string;
      return;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(line);
    if (heading) {
      headings.push({
        index,
        level: (heading[1] as string).length,
        text: (heading[2] ?? '').replace(/\s+#+$/, '').trim(),
      });
    }
  });
  return headings;
}

/** A `--section` value as a heading text: trimmed, any leading `#`s dropped. */
export function sectionName(section: string): string {
  return section.trim().replace(/^#+\s*/, '');
}

/** Where a section sits in its file. */
export interface SectionRange {
  /** The section's heading. */
  heading: Heading;
  /** 0-based line index of the next heading of the same or a higher level, or the line count. */
  endLine: number;
  /** Offset of the heading line's first character. */
  start: number;
  /** Offset the section ends at (exclusive): the next such heading, or the end of the text. */
  end: number;
}

/**
 * The section under `section` (matched case-insensitively, a leading `#` run
 * ignored): from its heading to the next heading of the same or a higher
 * level (its subsections are part of it), headings in fenced code not
 * counted. Null when no heading matches.
 */
export function sectionRange(
  text: string,
  section: string,
): SectionRange | null {
  const want = sectionName(section).toLowerCase();
  if (want === '') return null;
  const lines = text.split('\n');
  const headings = headingsOf(lines);
  const at = headings.findIndex((hd) => hd.text.toLowerCase() === want);
  const heading = headings[at];
  if (!heading) return null;
  const next = headings.slice(at + 1).find((hd) => hd.level <= heading.level);
  const endLine = next ? next.index : lines.length;
  const offsetOf = (line: number) =>
    lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
  return {
    heading,
    endLine,
    start: offsetOf(heading.index),
    end: next ? offsetOf(next.index) : text.length,
  };
}
