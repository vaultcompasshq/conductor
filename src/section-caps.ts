// THE ONE CAP of the text report's gate sections: how long one printed field
// is, how many rows a section lists, and the words that say either was cut.
// Every gate section of src/output-text.ts (a gate that ran, one that could
// not, its partial results, the preview's) bounds itself through this module,
// and the numbers are nowhere else.
//
// Presentation only. A count, the verdict, the exit code, SARIF and JSON are
// all taken from the findings themselves and never from what is printed.
//
// THE ORDER: the cap comes FIRST, on the text as the gate gave it, and every
// cleaner after it (escapeNonAscii, cleanOutputLine, cleanPreviewLine, the
// renderer's own oneLine). So an escape a cleaner writes is never cut in
// half. A cleaner can make a field longer afterwards (one character becomes a
// six-character escape), so a printed field is at most six times
// FIELD_CHARS_MAX plus the notice.

/**
 * The longest field, in characters, before it is cut.
 *
 * Above 2,000 on purpose: a could-not-run detail can already carry a 2,000
 * character excerpt of a gate's stderr with its own truncation words
 * (summariseStderr, src/normalize.ts) inside a sentence, and a cap at that
 * number would cut the same text twice.
 */
export const FIELD_CHARS_MAX = 4000;

/**
 * The most rows a section lists, under --verbose too: findings, lines of a
 * gate's stderr, or the items of one comma-separated list.
 *
 * As high as it is because the report's tests promise that 200,000 findings
 * and 200,000 stderr lines are printed whole (tests/large-gate-section.test.ts,
 * issue 297, and tests/partial-report.test.ts). A lower number is a decision
 * to change that promise.
 */
export const SECTION_ROWS_MAX = 200_000;

/**
 * Where a reader finds what a cut left out: the SARIF log, or only the gate
 * itself. SARIF has the findings of a primary run whole, its scalar facts,
 * skip reason and conductor's own notes. It does not have a gate's note (but
 * intent-guard's warning), the threshold, the intent note, a whole stderr, the
 * partial results or anything in the preview but its counts. The caller says
 * which, and tests/section-caps.test.ts holds it to the log.
 */
export type Whole = 'sarif' | 'gate';

const WHERE: Readonly<Record<Whole, string>> = {
  sarif: 'read the SARIF report (--format sarif)',
  gate: 'run the gate on its own to see all of it',
};

// What can stand between the notice's words and still read as the notice once
// the line is cleaned: white space, control characters (printed as spaces),
// the hyphen of the one-word form, and characters that print as nothing.
const GAP = '[-\\s\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2060]';

/** The notice's opening words, or the start of them at the end of a field, where the next field could finish them. */
const NOTICE_WORDS = new RegExp(`\\[(?=${GAP}*truncated(?:${GAP}+by(?:${GAP}+conductor|${GAP}*$)|${GAP}*$))`, 'gi');

/** An escape sequence the cut went through: a terminal one, or a backslash-u one the text already carried. */
const HALF_ESCAPE = /(?:\u001b(?:\[[0-9;?]*)?|\\(?:u[0-9a-fA-F]{0,3})?)$/;

/**
 * One field of a gate section: the text unchanged when it is no longer than
 * FIELD_CHARS_MAX, otherwise its start and a notice that says so.
 *
 * IN A FIELD THAT COMES THROUGH HERE, GATE TEXT CANNOT PRODUCE THE NOTICE
 * BYTE FOR BYTE. The notice's opening words in the gate's own text get a
 * space after the bracket, so text that quotes the notice does not read as
 * cut, and the notice is added after that, so a cut is always marked. Byte
 * for byte only: in a field that is not escaped as well, a look-alike letter
 * or an invisible character inside the words is not caught. And only here:
 * docs/INVARIANTS.md names the places in a report that carry gate text and do
 * not come through this function.
 *
 * `word`: the field is one word to a reader that splits the line at spaces (a
 * rule id, a package at a version; scripts/lib/summary.mjs), so the notice is
 * joined with hyphens. No notice holds a colon, which such a reader also
 * splits at.
 */
export function capField(text: string, whole: Whole, options: { word?: boolean } = {}): string {
  if (text.length <= FIELD_CHARS_MAX) {
    return text.replace(NOTICE_WORDS, '[ ');
  }
  // Never half of a surrogate pair: a high one at the end loses its low one.
  const last = text.charCodeAt(FIELD_CHARS_MAX - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? FIELD_CHARS_MAX - 1 : FIELD_CHARS_MAX;
  const kept = text.slice(0, end).replace(HALF_ESCAPE, '').replace(NOTICE_WORDS, '[ ');
  const notice = `[truncated by conductor, ${text.length} characters in total; ${WHERE[whole]}]`;
  return options.word === true ? `${kept}${notice.replace(/ /g, '-')}` : `${kept} ${notice}`;
}

/** "N more <what>, not shown here: <where>", the one wording for rows a section leaves out. */
export function moreNotShown(count: number, what: string, where: string): string {
  return `${count} more ${what}, not shown here: ${where}`;
}

/** Where the rows past SECTION_ROWS_MAX are, for moreNotShown. */
export function whereWhole(whole: Whole): string {
  return `${WHERE[whole]}.`;
}

/** The items of one comma-separated list, each a field, at most SECTION_ROWS_MAX of them. */
export function capList(items: readonly string[], whole: Whole): string[] {
  const shown = items.slice(0, SECTION_ROWS_MAX).map((item) => capField(item, whole));
  const more = items.length - shown.length;
  return more === 0 ? shown : [...shown, moreNotShown(more, 'item(s)', WHERE[whole])];
}
