# D2. Error object and registry

Date: not recorded (before 2026-10-28) · Version: before 1.0.0, revision not recorded · Where: 7

Errors: required `code` (UPPER_SNAKE), `message`, `retryable`; optional `hint`, `field`, `expected`, `received`, `suggestions`; `details[]` only when one input yields several errors. One registry per tool `{code, exit, retryable, meaning, fix}`.
