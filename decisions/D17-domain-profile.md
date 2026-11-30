# D17. `domain` is a fixed interoperable profile

Date: 2026-10-29 · Version: revision 5, before 1.0.0 · Where: Annex V, 9.8.2, 10.7

`domain` is a fixed interoperable profile: numeric `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`; string `minLength`, `maxLength`, `pattern` in an I-Regexp (RFC 9485) form both Rust and ECMAScript honour; for `json` arguments a minimal set of structural keywords. `format` is an annotation only. A stateless check outside the profile is not a precondition: it stays in step 6 with a registered code, declared as a validator in the self-description.
