// summaryField: the ONE function every pull-request-controlled field goes
// through on its way to a named-finding line (issue 144). Those lines reach
// the job log, the step summary and the pull request comment, and the last
// two render markdown, so each class of injection has a case here.

import { describe, expect, it } from '@jest/globals';

import { breakHashMarker, oneLine, summaryField } from '../src/escape.js';
import { breakWorkflowMarkers } from '../src/gate-runner.js';

describe('summaryField', () => {
  it('leaves an ordinary path, package name and sentence as they were', () => {
    expect(summaryField('src/app_main/index.test.ts:12', 160)).toBe('src/app_main/index.test.ts:12');
    expect(summaryField('@scope/left-pad@1.3.0 (packages/web/package.json)', 160)).toBe(
      '@scope/left-pad@1.3.0 (packages/web/package.json)'
    );
    expect(summaryField("Possible secret of type 'github-token'", 160)).toBe("Possible secret of type 'github-token'");
  });

  it('never returns a newline, a carriage return, a tab or any other control character', () => {
    const out = summaryField('a\nb\rc\td\u0000e\u001b[31mf\u007fg\u0085h i j', 400);
    expect(out).toMatch(/^[\x20-\x7e]*$/);
    expect(out.split('\n')).toHaveLength(1);
    expect(out).toContain('a\\u000ab\\u000dc\\u0009d');
  });

  it('never returns a backtick, so the field cannot close the code fence it is printed in', () => {
    const out = summaryField('x\n```\n# heading\n```js\n`inline`', 400);
    expect(out).not.toContain('`');
    expect(out).toBe("x\\u000a'''\\u000a# heading\\u000a'''js\\u000a'inline'");
  });

  // Issue 262: an osv-scanner advisory title quotes code in backticks, and the
  // reader of the job log and the comment saw a literal \u0060 for each one.
  it('prints a backtick as a plain apostrophe, so an advisory title reads as it was meant', () => {
    expect(summaryField('lodash vulnerable to Code Injection via `_.template` imports key names', 200)).toBe(
      "lodash vulnerable to Code Injection via '_.template' imports key names"
    );
    expect(summaryField('Prototype Pollution in `_.unset`, `_.omit`, and `_.pullAt`', 200)).toBe(
      "Prototype Pollution in '_.unset', '_.omit', and '_.pullAt'"
    );
    expect(summaryField('`x`', 200)).not.toContain('\\u0060');
  });

  it('holds every protection at once against a hostile field: backticks, pipes, HTML and newlines', () => {
    const hostile =
      '```\n</details>\r\n<img src=x onerror=alert(1)>| a | b |\n|---|---|\n&lt;b&gt;\u2028::error::x\u0085##[group]y`';
    const out = summaryField(hostile, 400);
    // One printable line.
    expect(out).toMatch(/^[\x20-\x7e]*$/);
    expect(out.split(/\r\n|\r|\n|\u0085|\u2028|\u2029/)).toHaveLength(1);
    // Nothing that can end a fence, open a tag or spell an entity.
    expect(out).not.toMatch(/[`<>&]/);
    expect(out).toContain("'''");
    expect(out).toContain('\\u003c/details\\u003e');
    expect(out).toContain('\\u0026lt;b\\u0026gt;');
    // No workflow command.
    expect(out).not.toContain('::');
    expect(out).not.toContain('##[');
    // A pipe is kept: these lines are only ever printed inside a code fence,
    // never in a table, so it is inert there, and the field is still one line.
    expect(out).toContain('| a | b |');
  });

  it('never returns an angle bracket or an ampersand, so no HTML tag, comment or entity survives', () => {
    const out = summaryField('<img src=x onerror=alert(1)></details><!-- conductor-report: pr-comment -->&lt;b&gt;', 400);
    expect(out).not.toMatch(/[<>&]/);
    expect(out).toContain('\\u003cimg src=x');
  });

  it('breaks up workflow commands, in both spellings', () => {
    for (const raw of ['::error::x', '::set-output name=a::b', ':::warning:::y', '##[error]z', '###[group]w']) {
      const out = summaryField(raw, 400);
      expect([raw, out.includes('::')]).toEqual([raw, false]);
      expect([raw, out.includes('##[')]).toEqual([raw, false]);
    }
  });

  it('escapes everything outside ASCII, a bidi override and a zero-width character included', () => {
    const out = summaryField('safe‮gpj.exe​é😀', 400);
    expect(out).toBe('safe\\u202egpj.exe\\u200b\\u00e9\\ud83d\\ude00');
  });

  it('collapses runs of spaces and trims, so a field cannot pad a line into another shape', () => {
    expect(summaryField('   a     b   ', 400)).toBe('a b');
  });

  it('caps the result, counting the escapes, and marks the cut', () => {
    const out = summaryField('`'.repeat(500), 60);
    expect(out.length).toBe(60);
    expect(out.endsWith('...')).toBe(true);
    expect(summaryField('x'.repeat(60), 60)).toBe('x'.repeat(60));
    expect(summaryField('x'.repeat(61), 60)).toBe(`${'x'.repeat(57)}...`);
  });

  it('returns its own output unchanged', () => {
    const once = summaryField('a`b<c>\n::d', 400);
    expect(once).toBe("a'b\\u003cc\\u003e\\u000a: :d");
    expect(summaryField(once, 400)).toBe(once);
  });
});

// The "##[" form has one definition, breakHashMarker, and the gate runner's
// breakWorkflowMarkers uses it. No input here holds two colons, which only the
// latter breaks, so the two give the same text.
describe('breakHashMarker and breakWorkflowMarkers', () => {
  it.each([
    ['', ''],
    ['#[', '#['],
    ['# #[', '# #['],
    ['a##b[', 'a##b['],
    ['##[', '# #['],
    ['###[', '## #['],
    ['####[x', '### #[x'],
    ['##[##[', '# #[# #['],
    ['##[group]x', '# #[group]x'],
    ['##[error]x', '# #[error]x'],
    ['##[ErRoR]X', '# #[ErRoR]X'],
    ['a ##[x] b ###[y]', 'a # #[x] b ## #[y]'],
  ])('both write %j as %j', (input, expected) => {
    expect(breakHashMarker(input)).toBe(expected);
    expect(breakWorkflowMarkers(input)).toBe(expected);
  });
});

// oneLine: the ONE function that keeps text a gate or the scanned repository
// supplied from starting a line of its own (audit 2026-12-08, M1). The text
// report puts every line it prints through it, and cleanOutputLine
// (src/gate-runner.ts) is built on it, so each class of character that some
// reader of the report treats as a line break has a case here.
describe('oneLine', () => {
  const codes = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('leaves printable text as it was, accents and all', () => {
    for (const text of ['src/app_main/index.test.ts:12', "Possible secret of type 'github-token'", 'caf\u00e9 \u65e5\u672c', '']) {
      expect(oneLine(text)).toBe(text);
    }
  });

  it('turns a line feed and a carriage return into a space, alone and as a pair', () => {
    expect(oneLine('a\nb')).toBe('a b');
    expect(oneLine('a\rb')).toBe('a b');
    expect(oneLine('a\r\nb')).toBe('a  b');
    expect(oneLine('\nverdict: exit 0\n')).toBe(' verdict: exit 0 ');
  });

  it('turns every C0 control character and DEL into a space', () => {
    for (const code of [...codes(0x00, 0x1f), 0x7f]) {
      expect([code, oneLine(`a${String.fromCharCode(code)}b`)]).toEqual([code, 'a b']);
    }
  });

  it('turns every C1 control character into a space, NEL (U+0085) included', () => {
    for (const code of codes(0x80, 0x9f)) {
      expect([code, oneLine(`a${String.fromCharCode(code)}b`)]).toEqual([code, 'a b']);
    }
  });

  it('turns the Unicode line separator and paragraph separator into a space', () => {
    expect(oneLine('a\u2028b')).toBe('a b');
    expect(oneLine('a\u2029b')).toBe('a b');
  });

  it('never returns anything a reader splits a line at, whatever it is given', () => {
    const every = [...codes(0x00, 0x1f), ...codes(0x7f, 0x9f), 0x2028, 0x2029]
      .map((code) => `x${String.fromCharCode(code)}`)
      .join('');
    const out = oneLine(every);
    expect(out).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    expect(out.split(/\r\n|\r|\n|\u0085|\u2028|\u2029|\v|\f/)).toHaveLength(1);
  });

  it('keeps the length: one character in, one character out, nothing cut', () => {
    const long = `${'x'.repeat(5000)}\n${'y'.repeat(5000)}`;
    expect(oneLine(long)).toHaveLength(long.length);
  });

  it('returns its own output unchanged', () => {
    const once = oneLine('a\nb\u2028c\u0085d');
    expect(oneLine(once)).toBe(once);
  });
});
