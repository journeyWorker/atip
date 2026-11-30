//! Every check against the fake tool (approaches/checker.md 7.2): the conforming fake passes every check of L2, and for
//! every check one seeded violation makes that check fail while every other MUST check still passes or does not apply.

mod support;

use std::sync::Mutex;

use support::{check_deep, scratch, seeded_fake};

/// Each seed of the fake tool and the one check it fails.
const SEEDS: [(&str, &str); 63] = [
    ("extraMember", "L0.envelope"),
    ("nullHint", "L0.no-null"),
    ("indented", "L0.compact"),
    ("contractVersion21", "L0.contract"),
    ("refusalExit1", "L0.outcome"),
    ("inputRetryable", "L0.error-class"),
    ("unregisteredWarning", "L0.registry"),
    ("refusalWrites", "L0.refusal-effects"),
    ("notFoundNoExpected", "L0.unknown-operation"),
    ("bareNotFound", "L0.bare"),
    ("unknownArgumentUnresolved", "L0.unknown-argument"),
    ("versionStderr", "L0.version"),
    ("versionWords", "L0.version-format"),
    ("textRefusalStdout", "L0.text-refusal"),
    ("jsonModeLate", "L0.json-mode"),
    ("extraNewline", "L0.one-document"),
    ("envelopeOnStderr", "L0.stderr"),
    ("stderrProgress", "L0.stderr-quiet"),
    ("prompts", "L0.no-prompt"),
    ("ciSwitch", "L0.no-env-switch"),
    ("treeLevelL1", "L1.tree"),
    ("defaultMember", "L1.catalog"),
    ("unknownCodeNotFound", "L1.schema-answers"),
    ("schemaWrites", "L1.no-state"),
    ("schemaUnstable", "L1.deterministic"),
    ("groupExpectedShort", "L1.groups"),
    ("noOperationOnSuccess", "L1.answers"),
    ("jobFieldWrong", "L1.error-field"),
    ("dataBreaksSchema", "L1.output-data"),
    ("exampleRefused", "L1.examples"),
    ("unknownKeyIgnored", "L1.input-unknown"),
    ("numericStringAccepted", "L1.input-type"),
    ("nameDefaulted", "L1.input-missing"),
    ("sizeUnbounded", "L1.domains"),
    ("constraintIgnored", "L1.constraints"),
    ("validatorReadsState", "L1.validators"),
    ("stateFirst", "L1.check-order"),
    ("nextStepBroken", "L1.steps"),
    ("cursorIgnoresArgs", "L1.paging"),
    ("fieldsLeaveUnselected", "L1.fields"),
    ("serveEnds", "L1.not-run"),
    ("helpLine", "L1.help-line"),
    ("helpJsonTree", "L1.help-json"),
    ("flagFormDiffers", "L1.flag-form"),
    ("conflictAsInvalid", "L1.input-conflict"),
    ("controlAccepted", "L1.control-in-document"),
    ("notJsonUnreadable", "L1.input-framing"),
    ("separateValueMisread", "L1.argv-grammar"),
    ("helpNoGuide", "L2.help-guide"),
    ("previewWrites", "L2.destructive-preview"),
    ("staleAccepted", "L2.destructive-stale"),
    ("halfCommits", "L2.destructive-half"),
    ("commitNoop", "L2.destructive-commit"),
    ("dryRunWrites", "L2.dry-run"),
    ("addAppends", "L2.idempotency"),
    ("keyIgnored", "L2.idempotency-key"),
    ("waitDoneFails", "L2.work"),
    ("streamNoEnd", "L2.stream"),
    ("batchNoItems", "L2.batch"),
    ("skillsUnknownOk", "L2.skills"),
    ("guideBadLine", "L2.guide-commands"),
    ("searchMisses", "L2.search"),
    ("readWrites", "L2.effects"),
];

#[test]
fn the_conforming_fake_tool_passes_every_check_of_l2() {
    let dir = scratch();
    let bin = seeded_fake(dir.path(), &[]);
    let output = check_deep(dir.path(), &bin, "L2");
    assert_eq!(output.code, Some(0), "{}", output.stdout);
    let results = output.results();
    let blocking: Vec<_> = results
        .iter()
        .filter(|(_, _, result)| result != "pass")
        .collect();
    assert!(blocking.is_empty(), "{blocking:?}");
    assert_eq!(results.len(), SEEDS.len(), "every check has its seed");
    for (_, id) in SEEDS {
        assert!(
            results.iter().any(|(check, _, _)| check == id),
            "{id} is no check of the report"
        );
    }
}

#[test]
fn every_seed_fails_exactly_its_own_check() {
    let problems = Mutex::new(Vec::new());
    let next = Mutex::new(0usize);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let at = {
                    let mut next = next.lock().expect("the counter");
                    let at = *next;
                    *next += 1;
                    at
                };
                let Some((seed, owner)) = SEEDS.get(at) else {
                    break;
                };
                let dir = scratch();
                let bin = seeded_fake(dir.path(), &[seed]);
                let output = check_deep(dir.path(), &bin, "L2");
                let results = output.results();
                let own = results
                    .iter()
                    .find(|(id, _, _)| id == owner)
                    .map(|(_, _, result)| result.clone());
                let others: Vec<String> = results
                    .iter()
                    .filter(|(id, strength, result)| {
                        id != owner
                            && strength == "MUST"
                            && (result == "fail" || result == "unprovided")
                    })
                    .map(|(id, _, result)| format!("{id} {result}: {}", output.check(id)["reason"]))
                    .collect();
                if own.as_deref() != Some("fail") || !others.is_empty() {
                    problems.lock().expect("the problems").push(format!(
                        "{seed}: {owner} is {own:?}{}{}",
                        if others.is_empty() { "" } else { "; also " },
                        others.join("; ")
                    ));
                }
            });
        }
    });
    let problems = problems.into_inner().expect("the problems");
    assert!(problems.is_empty(), "\n{}", problems.join("\n"));
}
