//! The command words of a request over the tool's clap tree, and `--help --json` and `--version --json`, refused (CLI
//! binding 2.1, 5.1.2).
//!
//! The machine-readable self-description is `schema`, never `--help`: with `--json`, `--help` and `--version` first
//! resolve the command words (so a word that is no command still answers `OPERATION_NOT_FOUND`) and then refuse with
//! `INPUT_INVALID`, `field` `""`. `--help` carries the hint `{text, operation: "schema", arguments: {operation: "<id>"}}`
//! for the operation or group the words resolved to (`{operation: "schema"}` at the root); `--version` carries a hint
//! whose text names `<tool> --version` and `meta.toolVersion`. [`json_request`] reads the flag from argv before clap has
//! parsed it, and [`Request::refusal`] builds the refusal over the tool's `clap::Command`. [`refuse_help`] and
//! [`refuse_version`] are the same refusals for a tool that finds the path words itself (a tool with a global option that
//! takes a value before the command names its words explicitly).
//!
//! [`resolve`] and [`require_operation`] are the resolution itself, for the request that is not a help request: a word
//! that is no command is `OPERATION_NOT_FOUND` (core 4.1.2), and a request that stops at a group or names nothing is
//! `OPERATION_REQUIRED`. Both list in `expected` the operation or group ids below the position where the words stopped
//! (core 4.1.2 asks for ids of the catalog; the CLI words are their last parts), and `OPERATION_NOT_FOUND` adds the
//! nearest of them as `suggestions`. The command words are the names of the clap tree's subcommands, without clap's own
//! `help`; an id is [`id::from_words`] of them (an operation id is its words joined by `_`, core 4.1.1).

use std::ffi::OsStr;

use clap::{ArgMatches, Command};
use serde_json::{Map, Value};

use crate::error::{Error, Hint};
use crate::id;

/// Which of the text flags was given with `--json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flag {
    /// `--help` or `-h`.
    Help,
    /// `--version` or `-V`.
    Version,
}

/// A call that asks for `--help` or `--version` and `--json`: the flag, and the words of argv that can be the command path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    /// The first of the text flags on argv.
    pub flag: Flag,
    /// The elements of argv before `--` that do not start with `-`, in order: the command path, then perhaps operands.
    /// Their values are not read here; the path is what resolves over the tool's tree.
    pub words: Vec<String>,
}

/// The request in `args` (the words after the program name), or `None` when argv does not hold both a text flag (`--help`,
/// `-h`, `--version`, `-V`) and `--json`, before the first `--`. When both text flags are given, the first one wins.
pub fn json_request<I, S>(args: I) -> Option<Request>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut json = false;
    let mut flag = None;
    let mut words = Vec::new();
    for arg in args {
        let arg = arg.as_ref();
        if arg == "--" {
            break;
        }
        match arg.to_str() {
            Some("--json") => json = true,
            Some("--help" | "-h") => flag = flag.or(Some(Flag::Help)),
            Some("--version" | "-V") => flag = flag.or(Some(Flag::Version)),
            Some(word) if !word.starts_with('-') => words.push(word.to_string()),
            _ => {}
        }
    }
    flag.filter(|_| json).map(|flag| Request { flag, words })
}

impl Request {
    /// The refusal of this request over the tool `tool` whose command tree is `root`: `OPERATION_NOT_FOUND` for a path that
    /// does not resolve, else the `INPUT_INVALID` refusal of the flag.
    pub fn refusal(&self, root: &Command, tool: &str) -> Error {
        match self.flag {
            Flag::Help => refuse_help(root, &self.words),
            Flag::Version => refuse_version(root, tool, &self.words),
        }
    }
}

/// What command words resolved to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    /// No word: the root.
    Root,
    /// A group: the id of a node that has subcommands.
    Group(String),
    /// An operation: the id of a node that has none. Words after it are its operands and are not read.
    Operation(String),
}

impl Resolved {
    /// The id of the group or operation; `None` at the root.
    pub fn id(&self) -> Option<&str> {
        match self {
            Resolved::Root => None,
            Resolved::Group(id) | Resolved::Operation(id) => Some(id),
        }
    }
}

/// The subcommands of `command` a caller can run: everything but clap's own `help`, sorted by name.
fn subcommands(command: &Command) -> Vec<&Command> {
    let mut subs: Vec<&Command> = command
        .get_subcommands()
        .filter(|sub| sub.get_name() != "help")
        .collect();
    subs.sort_by(|a, b| a.get_name().cmp(b.get_name()));
    subs
}

/// The ids of the children of the node at `path`: its operations and groups.
fn child_ids(command: &Command, path: &[String]) -> Vec<String> {
    subcommands(command)
        .iter()
        .map(|sub| id::from_words(path.iter().map(String::as_str).chain([sub.get_name()])))
        .collect()
}

/// The `schema` step that describes the node `id` (the tree at the root): the recovery a refusal's hint names.
fn schema_hint(id: Option<&str>, text: &str) -> Hint {
    let mut arguments = Map::new();
    if let Some(id) = id {
        arguments.insert("operation".to_string(), Value::String(id.to_string()));
    }
    Hint::operation("schema", arguments).with_text(text)
}

/// The words `words` resolve to over `root`, and the command they reach: the walk stops at the first command that has no
/// subcommands, whose following words are operands. There are no aliases and no abbreviations: a word is the name of a
/// subcommand or it is unknown (Annex S1 items 4 and 5).
fn walk<'c>(root: &'c Command, words: &[String]) -> Result<(Vec<String>, &'c Command), Error> {
    let mut command = root;
    let mut resolved: Vec<String> = Vec::new();
    for word in words {
        let subs = subcommands(command);
        if subs.is_empty() {
            break;
        }
        let Some(next) = subs.iter().find(|sub| sub.get_name() == word) else {
            let attempted =
                id::from_words(resolved.iter().map(String::as_str).chain([word.as_str()]));
            let expected = child_ids(command, &resolved);
            let suggestions = nearest(&attempted, &expected);
            let at = (!resolved.is_empty()).then(|| id::from_words(&resolved));
            return Err(
                Error::core("OPERATION_NOT_FOUND", format!("no operation {attempted}"))
                    .received(word.as_str())
                    .expected(expected)
                    .suggestions(suggestions)
                    .hint(schema_hint(
                        at.as_deref(),
                        "the schema operation lists the operations",
                    )),
            );
        };
        resolved.push(next.get_name().to_string());
        command = next;
    }
    Ok((resolved, command))
}

/// Resolves `words` (each already one command word) over the clap tree `root`.
///
/// # Errors
/// `OPERATION_NOT_FOUND` (core 4.1.2) for the first word that is no subcommand of the node before it, with `received` the
/// word, `expected` the ids of the node's children, `suggestions` the nearest of them, and a hint to `schema` for the
/// node. It names no `field`: the id did not resolve.
pub fn resolve(root: &Command, words: &[String]) -> Result<Resolved, Error> {
    let (resolved, command) = walk(root, words)?;
    Ok(
        match (resolved.is_empty(), subcommands(command).is_empty()) {
            (true, _) => Resolved::Root,
            (false, false) => Resolved::Group(id::from_words(&resolved)),
            (false, true) => Resolved::Operation(id::from_words(&resolved)),
        },
    )
}

/// The id of the operation `words` name over `root`.
///
/// # Errors
/// `OPERATION_NOT_FOUND` as [`resolve`]; `OPERATION_REQUIRED` (core 4.1.2) when the words stop at a group or name nothing,
/// with `expected` the ids of the group's children (the top-level ids at the root) and a hint to `schema` for the group.
pub fn require_operation(root: &Command, words: &[String]) -> Result<String, Error> {
    let (resolved, command) = walk(root, words)?;
    if !resolved.is_empty() && subcommands(command).is_empty() {
        return Ok(id::from_words(&resolved));
    }
    let group = (!resolved.is_empty()).then(|| id::from_words(&resolved));
    let message = match &group {
        Some(group) => format!("{group} is a group, not an operation"),
        None => "no operation was named".to_string(),
    };
    Err(Error::core("OPERATION_REQUIRED", message)
        .expected(child_ids(command, &resolved))
        .hint(schema_hint(
            group.as_deref(),
            "pick one of the operations listed; the schema operation describes them",
        )))
}

/// The command a parse resolved to: its words, its clap command and its matches.
#[derive(Debug, Clone)]
pub struct Leaf<'a> {
    /// The subcommand names from the root: `["member", "list"]`.
    pub words: Vec<String>,
    /// The deepest command the parse reached.
    pub command: &'a Command,
    /// The matches of that command.
    pub matches: &'a ArgMatches,
}

/// Follows the subcommands `matches` records down `root` to the command the parse reached, which is the one whose
/// arguments [`crate::input`] reads. `root` MUST be the command that produced `matches`, built (`Command::build`) so that
/// a parent's global options have reached its children.
pub fn leaf<'a>(root: &'a Command, matches: &'a ArgMatches) -> Leaf<'a> {
    let (mut command, mut matches) = (root, matches);
    let mut words = Vec::new();
    while let Some((name, sub_matches)) = matches.subcommand() {
        let Some(sub) = command.find_subcommand(name) else {
            break;
        };
        words.push(name.to_string());
        command = sub;
        matches = sub_matches;
    }
    Leaf {
        words,
        command,
        matches,
    }
}

/// `--help --json` over the path `words` (CLI binding 5.1.2): `OPERATION_NOT_FOUND` when a word is no command, else
/// `INPUT_INVALID` with `field` `""` and the hint `{text, operation: "schema", arguments: {operation: "<id>"}}` for the
/// operation or group the words resolved to (`{operation: "schema"}` at the root).
pub fn refuse_help(root: &Command, words: &[String]) -> Error {
    match resolve(root, words) {
        Ok(resolved) => Error::core(
            "INPUT_INVALID",
            "`--help` prints text for people and has no JSON form; the machine-readable description is the schema operation",
        )
        .field("")
        .hint(schema_hint(
            resolved.id(),
            "use schema for machine-readable self-description",
        )),
        Err(unknown) => unknown,
    }
}

/// `--version --json` over the path `words` (CLI binding 5.1.2): `OPERATION_NOT_FOUND` when a word is no command, else
/// `INPUT_INVALID` with `field` `""` and a hint whose text names `<tool> --version` and `meta.toolVersion`.
pub fn refuse_version(root: &Command, tool: &str, words: &[String]) -> Error {
    match resolve(root, words) {
        Ok(_) => Error::core(
            "INPUT_INVALID",
            "`--version` prints text for people and has no JSON form; `meta.toolVersion` of every answer carries the version",
        )
        .field("")
        .hint(Hint::text(format!(
            "run `{tool} --version` for the text, or read meta.toolVersion"
        ))),
        Err(unknown) => unknown,
    }
}

/// The candidates nearest to `word` by edit distance, best first, at most three: what a refusal lists as `suggestions`.
/// A candidate is near when its distance is at most a third of the word's length (at least two). `pub(crate)`: the one
/// edit-distance helper of the crate's refusals.
pub(crate) fn nearest(word: &str, candidates: &[String]) -> Vec<String> {
    let limit = (word.chars().count() / 3).max(2);
    let mut near: Vec<(usize, &String)> = candidates
        .iter()
        .map(|candidate| (distance(word, candidate), candidate))
        .filter(|(distance, _)| *distance <= limit)
        .collect();
    near.sort();
    near.into_iter()
        .take(3)
        .map(|(_, candidate)| candidate.clone())
        .collect()
}

fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut current = vec![i + 1];
        for (j, cb) in b.iter().enumerate() {
            current.push(
                (previous[j] + usize::from(ca != *cb))
                    .min(previous[j + 1] + 1)
                    .min(current[j] + 1),
            );
        }
        previous = current;
    }
    previous[b.len()]
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The hint a `--help --json` refusal carries for the node `id`.
    fn schema_step(id: &str) -> Value {
        json!({"text": "use schema for machine-readable self-description", "operation": "schema", "arguments": {"operation": id}})
    }

    fn tool() -> Command {
        Command::new("acme")
            .subcommand(Command::new("build").about("Build"))
            .subcommand(
                Command::new("member")
                    .about("Members")
                    .subcommand(Command::new("list").about("List"))
                    .subcommand(Command::new("show").about("Show")),
            )
            .subcommand(Command::new("schema").about("Describe"))
    }

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_string).collect()
    }

    fn hint_of(error: &Error) -> Value {
        serde_json::to_value(error.hint_value().expect("a hint")).expect("JSON")
    }

    #[test]
    fn the_flag_is_read_with_json_before_the_double_dash_only() {
        let request = |args: &[&str]| json_request(args.iter().copied());
        assert_eq!(
            request(&["member", "list", "--help", "--json"]),
            Some(Request {
                flag: Flag::Help,
                words: words("member list")
            })
        );
        assert_eq!(
            request(&["--json", "-h"]).map(|request| request.flag),
            Some(Flag::Help)
        );
        assert_eq!(
            request(&["-V", "--json"]).map(|request| request.flag),
            Some(Flag::Version)
        );
        assert_eq!(
            request(&["--version", "--help", "--json"]).map(|request| request.flag),
            Some(Flag::Version),
            "the first text flag wins"
        );
        assert_eq!(request(&["--help"]), None, "without --json it is text");
        assert_eq!(request(&["--version"]), None);
        assert_eq!(request(&["member", "--json"]), None, "no text flag");
        assert_eq!(request(&["member", "--", "--help", "--json"]), None);
        assert_eq!(
            request(&["member", "show", "7", "--help", "--json"]).map(|request| request.words),
            Some(words("member show 7")),
            "the words after a command are its operands"
        );
    }

    #[test]
    fn help_json_is_an_input_refusal_whose_hint_is_the_schema_step_of_the_path() {
        let root = tool();
        let error = refuse_help(&root, &words("member list"));
        assert_eq!(
            (error.code(), error.refused(), error.retryable()),
            ("INPUT_INVALID", true, false)
        );
        assert_eq!(error.field_pointer(), Some(""));
        assert_eq!(hint_of(&error), schema_step("member_list"));
        let group = refuse_help(&root, &words("member"));
        assert_eq!(hint_of(&group), schema_step("member"));
        let at_root = refuse_help(&root, &[]);
        assert_eq!(
            hint_of(&at_root),
            json!({"text": "use schema for machine-readable self-description", "operation": "schema"})
        );
        let operands = refuse_help(&root, &words("member show 7 now"));
        assert_eq!(
            hint_of(&operands),
            schema_step("member_show"),
            "operands are not path words"
        );
    }

    #[test]
    fn the_path_is_resolved_first_so_an_unknown_word_is_operation_not_found() {
        let root = tool();
        for error in [
            refuse_help(&root, &words("nosuch-xyz")),
            refuse_version(&root, "acme", &words("nosuch-xyz")),
        ] {
            assert_eq!(
                (error.code(), error.refused(), error.retryable()),
                ("OPERATION_NOT_FOUND", true, false)
            );
            assert_eq!(error.field_pointer(), None, "the id did not resolve");
            assert_eq!(error.received_value(), Some(&json!("nosuch-xyz")));
            assert_eq!(error.expected_values(), ["build", "member", "schema"]);
        }
        let nested = refuse_help(&root, &words("member lst"));
        assert_eq!(nested.code(), "OPERATION_NOT_FOUND");
        assert_eq!(nested.expected_values(), ["member_list", "member_show"]);
        assert_eq!(nested.suggested(), ["member_list"]);
        assert_eq!(
            hint_of(&nested)["arguments"],
            json!({"operation": "member"}),
            "the schema of the group that did resolve"
        );
    }

    #[test]
    fn version_json_is_an_input_refusal_whose_hint_names_the_text_flag_and_the_meta_member() {
        let root = tool();
        for path in ["", "member", "member list"] {
            let error = refuse_version(&root, "acme", &words(path));
            assert_eq!(
                (error.code(), error.refused(), error.retryable()),
                ("INPUT_INVALID", true, false)
            );
            assert_eq!(error.field_pointer(), Some(""));
            let text = error
                .hint_value()
                .and_then(|hint| hint.text.as_deref())
                .expect("hint text");
            assert!(
                text.contains("acme --version") && text.contains("meta.toolVersion"),
                "{text}"
            );
            assert_eq!(
                error
                    .hint_value()
                    .and_then(|hint| hint.operation.as_deref()),
                None
            );
        }
        let request = json_request(["member", "list", "--version", "--json"]).expect("a request");
        assert_eq!(request.refusal(&root, "acme").code(), "INPUT_INVALID");
        let unknown = json_request(["nosuch-xyz", "--version", "--json"]).expect("a request");
        assert_eq!(unknown.refusal(&root, "acme").code(), "OPERATION_NOT_FOUND");
    }

    #[test]
    fn a_group_or_nothing_is_operation_required_with_the_ids_below_it() {
        let root = tool();
        assert_eq!(
            require_operation(&root, &words("member list")),
            Ok("member_list".to_string())
        );
        let group = require_operation(&root, &words("member")).expect_err("a group");
        assert_eq!(
            (group.code(), group.refused(), group.retryable()),
            ("OPERATION_REQUIRED", true, false)
        );
        assert_eq!(group.expected_values(), ["member_list", "member_show"]);
        assert_eq!(group.field_pointer(), None);
        let nothing = require_operation(&root, &[]).expect_err("no word");
        assert_eq!(nothing.code(), "OPERATION_REQUIRED");
        assert_eq!(nothing.expected_values(), ["build", "member", "schema"]);
        assert_eq!(
            require_operation(&root, &words("memberx"))
                .expect_err("unknown")
                .code(),
            "OPERATION_NOT_FOUND"
        );
    }

    #[test]
    fn the_leaf_of_a_parse_is_the_command_and_matches_its_arguments_are_read_from() {
        let mut root = Command::new("acme").subcommand(
            Command::new("member").subcommand(Command::new("show").arg(clap::Arg::new("number"))),
        );
        root.build();
        let matches = root
            .clone()
            .try_get_matches_from(["acme", "member", "show", "7"])
            .expect("parses");
        let leaf = leaf(&root, &matches);
        assert_eq!(leaf.words, ["member", "show"]);
        assert_eq!(leaf.command.get_name(), "show");
        assert_eq!(
            leaf.matches.get_one::<String>("number").map(String::as_str),
            Some("7")
        );
    }

    #[cfg(feature = "validate")]
    #[test]
    fn every_refusal_is_a_valid_error_object() {
        let root = tool();
        let refusals = [
            refuse_help(&root, &words("member list")),
            refuse_help(&root, &[]),
            refuse_version(&root, "acme", &[]),
            refuse_help(&root, &words("member lst")),
            require_operation(&root, &words("member")).expect_err("a group"),
        ];
        for error in refusals {
            let value = serde_json::to_value(&error).expect("JSON");
            assert_eq!(
                crate::schema::problems(crate::schema::Shape::Error, &value),
                Vec::<String>::new(),
                "{value}"
            );
        }
    }
}
