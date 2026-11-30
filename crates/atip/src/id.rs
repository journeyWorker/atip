//! Operation ids and argument names, and the conversions every binding makes from them (core 4.1).
//!
//! An operation id is lower-case words joined by `_` (`finding_close`); `_` never occurs inside a word, so the id and
//! its words convert both ways: the CLI command words (`finding close`), the HTTP route (`POST {base}/finding/close`) and
//! the MCP tool name (the id itself). An argument name is lower camelCase (`forAgent`); its CLI long option is the name
//! with each capital turned into `-` and the lower-case letter (`--for-agent`), and only a name of the grammar converts
//! back.

/// The longest operation id (core 4.1.1), so that a host prefix still fits a model API's 64-character tool names when the
/// id keeps to the recommended 48.
pub const MAX_OPERATION_ID: usize = 64;

/// Whether `word` is one word of an operation id: `lower *( lower / DIGIT ) *( "-" 1*( lower / DIGIT ) )`.
pub fn is_word(word: &str) -> bool {
    let mut parts = word.split('-');
    let first = parts.next().unwrap_or_default();
    first.starts_with(|c: char| c.is_ascii_lowercase())
        && first.chars().all(is_lower_or_digit)
        && parts.all(|part| !part.is_empty() && part.chars().all(is_lower_or_digit))
}

fn is_lower_or_digit(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

/// Whether `id` is an operation id: one or more [words](is_word) joined by `_`, at most [`MAX_OPERATION_ID`] characters.
pub fn is_operation_id(id: &str) -> bool {
    id.len() <= MAX_OPERATION_ID && id.split('_').all(is_word)
}

/// The words of an operation id, in order: `finding_close` → `finding`, `close`.
pub fn words(id: &str) -> impl Iterator<Item = &str> {
    id.split('_')
}

/// The operation id of a sequence of words: `finding`, `close` → `finding_close`.
pub fn from_words<I, S>(words: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut id = String::new();
    for word in words {
        if !id.is_empty() {
            id.push('_');
        }
        id.push_str(word.as_ref());
    }
    id
}

/// The group of an operation id, the id without its last word: `billing_invoice_send` → `billing_invoice`; `None` for
/// a one-word id.
pub fn group_of(id: &str) -> Option<&str> {
    id.rsplit_once('_').map(|(group, _)| group)
}

/// The HTTP route of an operation id under the deployment prefix `base` (HTTP binding 2.1.2): `finding_close` →
/// `{base}/finding/close`. `base` is a path prefix without a trailing `/`, possibly empty.
pub fn route(base: &str, id: &str) -> String {
    let mut path = String::with_capacity(base.len() + id.len() + 1);
    path.push_str(base);
    for word in words(id) {
        path.push('/');
        path.push_str(word);
    }
    path
}

/// The operation or group id a request path names under `base`, the inverse of [`route`]: `{base}/finding/close` →
/// `finding_close`, `{base}` and `{base}/` → `""` (no operation named). `None` when the path is outside `base` or carries a
/// query string, which no operation route has (HTTP binding 4.3).
pub fn of_route<'p>(base: &str, path: &'p str) -> Option<String> {
    if path.contains('?') {
        return None;
    }
    let rest: &'p str = path.strip_prefix(base)?;
    if !(rest.is_empty() || rest.starts_with('/')) {
        return None;
    }
    Some(from_words(rest.split('/').filter(|word| !word.is_empty())))
}

/// Whether `name` is an argument name: lower camelCase, `^[a-z][a-z0-9]*([A-Z][a-z0-9]*)*$` (core 4.1.4).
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
    fn an_operation_id_and_its_words_convert_both_ways() {
        assert!(is_operation_id("finding_close"));
        assert!(is_operation_id("schema"));
        assert!(is_operation_id("deploy-env_start"));
        assert!(!is_operation_id("Finding_close"));
        assert!(!is_operation_id("finding__close"));
        assert!(!is_operation_id("finding_"));
        assert!(!is_operation_id(&"a".repeat(65)));
        assert_eq!(
            words("billing_invoice_send").collect::<Vec<_>>(),
            ["billing", "invoice", "send"]
        );
        assert_eq!(
            from_words(["billing", "invoice", "send"]),
            "billing_invoice_send"
        );
        assert_eq!(group_of("billing_invoice_send"), Some("billing_invoice"));
        assert_eq!(group_of("schema"), None);
    }

    #[test]
    fn a_route_is_the_words_under_the_base() {
        assert_eq!(route("/api", "finding_close"), "/api/finding/close");
        assert_eq!(route("", "schema"), "/schema");
        assert_eq!(
            of_route("/api", "/api/finding/close").as_deref(),
            Some("finding_close")
        );
        assert_eq!(of_route("/api", "/api").as_deref(), Some(""));
        assert_eq!(of_route("/api", "/api/").as_deref(), Some(""));
        assert_eq!(of_route("/api", "/apix/finding"), None);
        assert_eq!(of_route("/api", "/api/member/list?limit=2"), None);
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
