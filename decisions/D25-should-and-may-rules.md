# D25. New SHOULD and MAY rules

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: Annex S1, 7.4.3, 8.3.1, `approaches/checker.md`

New SHOULD and MAY rules: an L0 tool SHOULD offer `schema --errors` and the checker compares it with the fixture; tool-wide options SHOULD be accepted wherever `--json` is, groups included; a write whose failure point cannot be shown to be before the work MAY report it as during-the-work (exit 1), while exit 2 still means nothing changed.
