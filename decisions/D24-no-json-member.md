# D24. No per-command member for `--json`

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 4.3.2, 6.8, 9.5

No per-command member saying whether a command accepts `--json`. The command document already lists `json` in `options`, and 4.2 requires it on every command with a report or artifact output, so the member would repeat `options` and could disagree with it. A tool that builds `next` knows its own parser; a caller gets `argv` ready-made. To be revisited if a tool shows a case that `options` does not answer.
