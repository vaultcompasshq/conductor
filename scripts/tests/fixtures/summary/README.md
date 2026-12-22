# Summary fixtures

The full text reports of six demo pull requests (6, 7, 8, 11, 15 and 16) on
the public demo repository vaultcompasshq/conductor-proof, as conductor
1.3.0 posted them in its pull request comment on 2026-12-20, taken from the
folded "Full report" block of each comment.

One line is put back in each `demo-pr-N.txt`: the comment leaves the
control-changes pointer line out of the report it shows (it is for the
Action, issue 264), and the report file the poster reads has it. It goes
where renderText prints it (src/output-text.ts), directly under the named
findings and above the next-step lines, and its numbers are the line
numbers of the pull-request-mode count line, the proposed lines under it
(demo 7 has one) and the verdict sentence in the file with the pointer in
it, in the form src/output-text.ts#controlChangesPointer writes. Nothing
else is changed.

`demo-pr-8-as-posted.txt` is demo 8 exactly as the comment showed it,
without the pointer line.
