// Pure text sanitizers with no dependency on any other module here, so a
// renderer or the gate runner can import them without importing the policy
// diff or anything heavier.

/**
 * Every character outside printable ASCII as a \uXXXX escape (an astral
 * character as its two surrogate escapes), so head-chosen text cannot smuggle
 * a bidi override or a zero-width character into the report. Used for a head
 * policy value (renderValue, src/policy-diff.ts), and for every preview line
 * (cleanPreviewLine, src/gate-runner.ts), whose gate text the head's own
 * control files can choose (audit 2026-10-27, N3).
 */
export function escapeNonAscii(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** What oneLine replaces: C0, DEL, C1 (NEL among them), U+2028 and U+2029. */
const LINE_BREAKING = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * ONE LINE, WHATEVER THE TEXT WAS. Every character some reader of a report
 * treats as the end of a line becomes one space: the C0 control characters
 * (line feed, carriage return, tab, vertical tab, form feed and escape among
 * them), DEL, the C1 control characters (NEL, U+0085, among them), and the
 * Unicode line and paragraph separators (U+2028, U+2029).
 *
 * This is the ONE definition of that set. The text report puts every line it
 * prints through this function (renderText, src/output-text.ts), and
 * cleanOutputLine (src/gate-runner.ts), which the job-log lines, a gate's
 * stderr excerpt and the preview block use, is this plus the workflow-marker
 * break. So a dependency name, a file name, an allow value, a finding's
 * message or a gate's proposal line cannot start a report line of its own:
 * a line of the report is a line conductor composed, with conductor's own
 * words at the front of it (audit 2026-12-08, M1).
 *
 * A space, not an escape: it is what cleanOutputLine has always written for
 * gate text, and a gate's own multi-line message stays readable. One
 * character in, one out, so nothing is cut. A path and a package name are
 * also printed with escapeNonAscii, where a line feed shows as its escape.
 *
 * NOT for SARIF or JSON output, which keep every character: a JSON string
 * escapes its own line breaks.
 */
export function oneLine(text: string): string {
  return text.replace(LINE_BREAKING, ' ');
}

/**
 * "##[" with a space put inside it, so a job log reader sees no command. One
 * pass is enough: no "##[" is left, however long the run of "#".
 */
export function breakHashMarker(text: string): string {
  return text.replace(/#(?=#\[)/g, '# ');
}

/**
 * ONE FIELD OF A NAMED-FINDING LINE, made safe for the three places such a
 * line is printed: the job log, the step summary and the pull request
 * comment (issue 144). A finding's rule, path, package name and message are
 * all text a pull request can choose, so every one of them goes through
 * here, and nothing else writes a field of those lines.
 *
 * What comes back is one line of printable ASCII, at most `max` characters:
 *
 *  - every character outside printable ASCII is a \uXXXX escape: a newline,
 *    a carriage return and a tab cannot start a second line, and a bidi
 *    override or a zero-width character is visible;
 *  - a backtick becomes a plain apostrophe. The lines are printed inside a
 *    fenced code block, where a backtick run is the only thing that could
 *    end the fence, so no backtick may come back; an apostrophe is inert
 *    there and in markdown outside one, and reads as the quote mark an
 *    advisory title meant by it (issue 262: the \u0060 escape used here
 *    before made a reader see \u0060_.template\u0060). The full report
 *    keeps the gate's own text;
 *  - an angle bracket and an ampersand are \uXXXX escapes, so no HTML tag,
 *    comment or entity survives outside a fence either;
 *  - "::" and "##[" are broken up with a space, so a job log reader sees no
 *    workflow command;
 *  - runs of spaces are collapsed and the result is trimmed and cut at `max`
 *    with a "..." marker, escapes counted.
 *
 * NOT escaped: the rest of markdown's punctuation (an underscore, a star, a
 * bracket). A path is full of it, and it is inert inside the fence both
 * consumers print these lines in; they check that for themselves and omit a
 * line holding a backtick or anything unprintable.
 */
export function summaryField(raw: string, max: number): string {
  const escaped = escapeNonAscii(raw)
    .replace(/`/g, "'")
    .replace(/[<>&]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/:(?=:)/g, ': ');
  const flat = breakHashMarker(escaped)
    .replace(/ {2,}/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 3))}...` : flat;
}
