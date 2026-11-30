# D16. Owner decisions on the revision-3 open questions

Date: 2026-10-29 · Version: revision 4, before 1.0.0 · Where: 6.9, 7.3.1, 6.10, Annex F, Annex S2 rule 11, 12.4

| # | Owner decision 2026-10-29, revision 4 | Where |
|---|---|---|
| D16.1 (revision-3 question 18.1) | Reserve `CURSOR_INVALID` (exit 2, not retryable): twelve reserved codes. | 6.9, 7.3.1 |
| D16.2 (revision-3 question 18.2) | Keep projection by restriction, made sound: only the cut nodes are restricted, with no `const`, `enum` or other keyword that can reject a projection of a valid value. | 6.10, Annex F, Annex S2 rule 11 |
| D16.3 (revision-3 question 18.3) | No reserved code for an uncertain operation outcome; the refusal is tool-specific, not retryable, names a durable inspection command, keeps the key reserved, and the guide says how to resolve it. | 12.4 |
