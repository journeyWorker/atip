//! Operation ids and argument names, and the conversions every binding makes from them (ATIP-0018 1).
//!
//! An operation id is `[collection "."] verb` (`members.get`, or a root operation's bare `schema`); neither `.` nor `_`
//! occurs inside a word, so an id splits into its collection and verb one way only. The CLI writes it as its words
//! (`members get`), HTTP folds it into a route from the catalog (`crate::http`), MCP carries it as the `operation` of the
//! tool of its effect. An argument name is lower camelCase (`forAgent`); its CLI long option is the name with each
//! capital turned into `-` and the lower-case letter (`--for-agent`), and only a name of the grammar converts back.

/// The longest operation id (ATIP-0018 1.1).
pub const MAX_OPERATION_ID: usize = 64;

/// The five standard verbs (ATIP-0018 1.5), in the spec's order.
pub const STANDARD_VERBS: [&str; 5] = ["list", "get", "create", "update", "delete"];

/// Whether `verb` is one of the five standard verbs.
pub fn is_standard_verb(verb: &str) -> bool {
    STANDARD_VERBS.contains(&verb)
}

/// Whether `word` is one word of an operation id: `lower *( lower / DIGIT ) *( "-" 1*( lower / DIGIT ) )`.
pub fn is_word(word: &str) -> bool {
    let mut pieces = word.split('-');
    let first = pieces.next().unwrap_or_default();
    first.starts_with(|c: char| c.is_ascii_lowercase())
        && first.chars().all(is_lower_or_digit)
        && pieces.all(|piece| !piece.is_empty() && piece.chars().all(is_lower_or_digit))
}

fn is_lower_or_digit(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

/// Whether `id` is an operation id: `[collection "."] verb`, each a [word](is_word), at most [`MAX_OPERATION_ID`]
/// characters.
pub fn is_operation_id(id: &str) -> bool {
    if id.len() > MAX_OPERATION_ID {
        return false;
    }
    match id.split_once('.') {
        Some((collection, verb)) => is_word(collection) && is_word(verb),
        None => is_word(id),
    }
}

/// The collection and the verb of an operation id: `members.get` → (`Some("members")`, `get`), `schema` → (`None`,
/// `schema`). A string with no `.` is all verb.
pub fn split(id: &str) -> (Option<&str>, &str) {
    match id.split_once('.') {
        Some((collection, verb)) => (Some(collection), verb),
        None => (None, id),
    }
}

/// The operation id of a collection (or none, for a root operation) and a verb.
pub fn join(collection: Option<&str>, verb: &str) -> String {
    match collection {
        Some(collection) => format!("{collection}.{verb}"),
        None => verb.to_string(),
    }
}

/// The CLI command words of an operation id (CLI binding 2.1.1): `members.get` → `members`, `get`.
pub fn words(id: &str) -> impl Iterator<Item = &str> {
    id.split('.')
}

/// Whether `name` is an argument name: lower camelCase, `^[a-z][a-z0-9]*([A-Z][a-z0-9]*)*$` (ATIP-0018 1.4).
pub fn is_argument_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase()) && chars.all(|c| c.is_ascii_alphanumeric())
}

/// The CLI long option of an argument, without the leading `--`: each capital becomes `-` and its lower-case letter
/// (`forAgent` → `for-agent`, `planDigest` → `plan-digest`; CLI binding 2.1.2).
pub fn flag_name(argument: &str) -> String {
    let mut flag = String::with_capacity(argument.len() + 4);
    for c in argument.chars() {
        if c.is_ascii_uppercase() {
            flag.push('-');
            flag.push(c.to_ascii_lowercase());
        } else {
            flag.push(c);
        }
    }
    flag
}

/// The argument a CLI long option (without `--`) names, the inverse of [`flag_name`]: `for-agent` → `forAgent`. `None`
/// for a word no argument name converts to (`for--agent`, `for-2`, `For`), since only a `-` followed by a lower-case
/// letter stands for a capital.
pub fn argument_of_flag(flag: &str) -> Option<String> {
    let mut name = String::with_capacity(flag.len());
    let mut chars = flag.chars();
    while let Some(c) = chars.next() {
        if c == '-' {
            let next = chars.next().filter(char::is_ascii_lowercase)?;
            name.push(next.to_ascii_uppercase());
        } else if c.is_ascii_lowercase() || c.is_ascii_digit() {
            name.push(c);
        } else {
            return None;
        }
    }
    is_argument_name(&name).then_some(name)
}

/// A word in kebab-case or snake_case as an argument name: each `-` or `_` followed by a letter becomes that letter in
/// upper case (`dry-run` → `dryRun`, `plan_digest` → `planDigest`). The name of an argument clap knows only by its id.
pub fn camel_case(word: &str) -> String {
    let mut name = String::with_capacity(word.len());
    let mut upper = false;
    for c in word.chars() {
        if c == '-' || c == '_' {
            upper = !name.is_empty();
        } else if upper {
            name.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            name.push(c);
        }
    }
    name
}

/// The argument name of a clap argument: the name its long option converts back to ([`argument_of_flag`]), else
/// ([`camel_case`]) its id. A tool's projection and its argv reading use this one rule, so both name an argument alike.
pub fn clap_argument_name(arg: &clap::Arg) -> String {
    arg.get_long()
        .and_then(argument_of_flag)
        .unwrap_or_else(|| camel_case(arg.get_id().as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_operation_id_is_a_collection_and_a_verb_or_a_bare_verb() {
        for id in ["members.get", "schema", "plan-items.create", "skills.list"] {
            assert!(is_operation_id(id), "{id}");
        }
        for id in [
            "Members.get",
            "members..get",
            "members.",
            ".get",
            "a.b.c",
            "member_show",
            "members.get-",
        ] {
            assert!(!is_operation_id(id), "{id}");
        }
        assert!(!is_operation_id(&format!("{}.get", "a".repeat(61))));
        assert_eq!(split("members.get"), (Some("members"), "get"));
        assert_eq!(split("schema"), (None, "schema"));
        assert_eq!(join(Some("members"), "tag"), "members.tag");
        assert_eq!(join(None, "lint"), "lint");
        assert_eq!(words("members.get").collect::<Vec<_>>(), ["members", "get"]);
        assert!(is_standard_verb("delete") && !is_standard_verb("tag"));
    }

    #[test]
    fn an_argument_name_and_its_flag_convert_both_ways() {
        for (name, flag) in [
            ("forAgent", "for-agent"),
            ("planDigest", "plan-digest"),
            ("dryRun", "dry-run"),
            ("all", "all"),
            ("v2", "v2"),
        ] {
            assert!(is_argument_name(name));
            assert_eq!(flag_name(name), flag);
            assert_eq!(argument_of_flag(flag).as_deref(), Some(name));
        }
        assert!(!is_argument_name("for_agent"));
        assert!(!is_argument_name("ForAgent"));
        assert_eq!(argument_of_flag("for--agent"), None);
        assert_eq!(argument_of_flag("for-2"), None);
        assert_eq!(argument_of_flag("for-"), None);
        assert_eq!(argument_of_flag("For"), None);
        assert_eq!(camel_case("dry-run"), "dryRun");
        assert_eq!(camel_case("plan_digest"), "planDigest");
        assert_eq!(camel_case("number"), "number");
        let flag = clap::Arg::new("for_agent").long("for-agent");
        assert_eq!(clap_argument_name(&flag), "forAgent");
        assert_eq!(
            clap_argument_name(&clap::Arg::new("member_number")),
            "memberNumber"
        );
    }
}
