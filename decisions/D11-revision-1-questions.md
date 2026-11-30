# D11. Owner decisions on the revision-1 open questions

Date: 2026-10-28 · Version: before 1.0.0, answers to the revision-1 questions · Where: 8.6, 9.1.1, 9.7.2, 6.7, 10.7, 4.5, 6.9, 6.10, Annex F, 6.8, 13, 7.4.2, 8.3, 7.3, 12.4, 11.8, 6.6, 9.9, 4.1.1, 4.3.5, 7.5, 10.5, Annex S1

Owner decisions 2026-10-28 on the revision-1 open questions, listed below as D11.1-D11.18.

| Decision | Owner decision 2026-10-28 | Where |
|---|---|---|
| D11.1 (revision-1 question 18.1): lute exit 3 | No exit 3. An incomplete walk is exit 1 with a registered code; an accepted patch is exit 0 with its changes in `data`. | 8.6 |
| D11.2 (revision-1 question 18.2): `schema` text mode | Text-mode `schema` exists and is not part of the contract; it MAY print the JSON document. | 9.1.1 |
| D11.3 (revision-1 question 18.3): `count` | Kept; new count options SHOULD NOT be added; its scalar input and occurrence-based default are the exception to "repeatable = array". | 9.7.2 |
| D11.4 (revision-1 question 18.4): `meta.context` | Keys are the context option names, values the resolved values, relative paths, absent keys omitted; explicit > env > discovered/default. | 6.7, 10.7 |
| D11.5 (revision-1 question 18.5): paging and fields | Reserve `--limit`, `--cursor`, `--all`, `--fields`; `meta.page {returned, nextCursor?, total?}`; `meta.truncated`; `meta.fields` and projection with a reduced `required` set. | 4.5, 6.9, 6.10, Annex F |
| D11.6 (revision-1 question 18.6): `next` | `{command, argv, reason?}`, `argv` without the executable; allowed on success and failure; transport keys under `x-<tool>`. | 6.8 |
| D11.7 (revision-1 question 18.7): streams | NDJSON lines with `type`: `start`, `event`, `end` with the ordinary envelope as `result`; no `end` means cut off. | 13 |
| D11.8 (revision-1 question 18.8): failures while working | Before any effect 2; after work began 1; `INTERNAL` 1; distinct codes when a category occurs at both stages; no call-site overrides. Restated by D15: the boundary is whether the command ran, not whether it made an effect. | 7.4.2, 8.3 |
| D11.9 (revision-1 question 18.9): reserved codes | Keep the reserved codes, including `UNKNOWN_COMMAND` and `COMMAND_REQUIRED`. | 7.3 |
| D11.10 (revision-1 question 18.10): operation key | Reserve `--operation <KEY>` (input key `operation`); same key with a different payload refuses; in-flight work is recovered, not restarted. | 12.4 |
| D11.11 (revision-1 question 18.11): `--yes` | No `--yes`; preview + `--commit --plan-digest` only. | 11.8 |
| D11.12 (revision-1 question 18.12): `meta.contract` | REQUIRED on `schema` answers, SHOULD on every envelope. | 6.6 |
| D11.13 (revision-1 question 18.13): output schemas at L1 | Required at L1, including the JSON representation of artifacts. | 9.9 |
| D11.14 (revision-1 question 18.14): depth | SHOULD NOT exceed two words; the checker warns. | 4.1.1 |
| D11.15 (revision-1 question 18.15): `--json` position | Required after the path, allowed before it. | 4.3.5 |
| D11.16 (revision-1 question 18.16): warnings | `{code, message, field?}` with registered codes. | 7.5 |
| D11.17 (revision-1 question 18.17): typed operands | Operands take their operand's valueType in `--input`, numeric strings normalised, `json` operands any JSON value. | 10.5 |
| D11.18 (revision-1 question 18.18): short options | Allowed and listed; new ones discouraged. | Annex S1 |
