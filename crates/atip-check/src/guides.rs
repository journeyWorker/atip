//! `atip skills show`: the guides for agents built into the binary (core 12.8, CLI binding 5.3), embedded at build time
//! from `crates/atip-check/guides/`, so a guide always matches the binary it ships in and reads no state.

use serde_json::{json, Value};

use atip::Error;

use crate::output::error;

/// The guide `skills show` answers without a name.
pub const DEFAULT: &str = "checker";

/// Every guide of this build: its name and its Markdown. The first is [`DEFAULT`].
pub const GUIDES: [(&str, &str); 1] = [(DEFAULT, include_str!("../guides/checker.md"))];

/// The name of every guide, in the order of [`GUIDES`].
pub fn names() -> Vec<&'static str> {
    GUIDES.iter().map(|(name, _)| *name).collect()
}

/// The `data` of `skills_show` for `name` (`schema/2/guide.schema.json`), the default guide for `None`, with its Markdown.
///
/// # Errors
/// `GUIDE_NOT_FOUND`, `field` `/name`, `expected` the guides, for a name that is no guide.
pub fn guide(name: Option<&str>) -> Result<(Value, &'static str), Error> {
    let wanted = name.unwrap_or(DEFAULT);
    GUIDES
        .iter()
        .find(|(name, _)| *name == wanted)
        .map(|(name, text)| {
            (
                json!({"name": name, "text": text, "guides": names()}),
                *text,
            )
        })
        .ok_or_else(|| {
            error("GUIDE_NOT_FOUND", format!("no guide is named {wanted}"))
                .field("/name")
                .expected(names())
        })
}

#[cfg(test)]
mod tests {
    use atip::schema::Shape;

    use super::{guide, names, DEFAULT};

    #[test]
    fn every_guide_validates_and_its_command_lines_parse() {
        for name in names() {
            let (data, text) = guide(Some(name)).expect("a guide");
            assert!(
                atip::schema::problems(Shape::Guide, &data).is_empty(),
                "{name}: {:?}",
                atip::schema::problems(Shape::Guide, &data)
            );
            let mut fenced = false;
            for line in text.lines() {
                if line.starts_with("```") {
                    fenced = !fenced;
                    continue;
                }
                let Some(words) = line.strip_prefix("atip ").filter(|_| fenced) else {
                    continue;
                };
                let words = words
                    .replace("<BINARY>", "atip")
                    .replace("<FILE>", "f.json")
                    .replace("<LEVEL>", "L0")
                    .replace("<CODE>", "FIXTURE_INVALID");
                let parsed = atip::check::parse_argv(
                    crate::spec::described().catalog(),
                    &words
                        .split_whitespace()
                        .map(str::to_string)
                        .collect::<Vec<_>>(),
                );
                assert!(
                    parsed.operation.is_some() && parsed.problems.is_empty(),
                    "{name}: {line}: {:?}",
                    parsed.problems
                );
            }
        }
        assert_eq!(guide(None).expect("the default").0["name"], DEFAULT);
        let missing = guide(Some("nosuch")).expect_err("no such guide");
        assert_eq!(missing.code(), "GUIDE_NOT_FOUND");
    }
}
