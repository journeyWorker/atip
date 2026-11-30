//! The operation tree of a clap command (core 4.1, CLI binding 2.1): ids from the subcommand words, groups before the
//! operations below them, and the resolution of the words a caller gave.

use clap::Command;

use crate::id;

use super::Problem;

/// The subcommands of `cmd` a caller can run: everything but clap's own `help`, sorted by name.
pub fn subcommands(cmd: &Command) -> Vec<&Command> {
    let mut subs: Vec<&Command> = cmd
        .get_subcommands()
        .filter(|sub| sub.get_name() != "help")
        .collect();
    subs.sort_by(|a, b| a.get_name().cmp(b.get_name()));
    subs
}

/// One node of the tree below the root.
#[derive(Debug, Clone)]
pub struct Node<'a> {
    /// The operation or group id: the words joined by `_`.
    pub id: String,
    pub cmd: &'a Command,
    /// The ids of the direct children, in tree order; empty for an operation.
    pub children: Vec<String>,
}

impl Node<'_> {
    /// Whether the node is a group (core 4.1.2).
    pub fn is_group(&self) -> bool {
        !self.children.is_empty()
    }
}

fn unsupported(operation: &str, shape: String) -> Problem {
    Problem::Unsupported {
        operation: operation.to_string(),
        argument: None,
        shape,
    }
}

/// What the catalog cannot say of one command of the tree: a word outside the grammar, an alias (nothing is auto-corrected
/// or kept under another name, Annex S1 items 4 and 5), a hidden command (the catalog would not list what the parser
/// runs), external subcommands.
fn check(cmd: &Command, id: &str) -> Result<(), Problem> {
    let word = cmd.get_name();
    if !id::is_word(word) {
        return Err(unsupported(
            id,
            format!("the command word `{word}` is not a word of an operation id (lower-case letters, digits, single `-` inside)"),
        ));
    }
    if !id::is_operation_id(id) {
        return Err(unsupported(
            id,
            format!(
                "the operation id is longer than {} characters",
                id::MAX_OPERATION_ID
            ),
        ));
    }
    if cmd.get_all_aliases().next().is_some()
        || cmd.get_short_flag().is_some()
        || cmd.get_long_flag().is_some()
    {
        return Err(unsupported(
            id,
            "the command has an alias or is a flag subcommand: a command is run by its one name"
                .to_string(),
        ));
    }
    if cmd.is_hide_set() {
        return Err(unsupported(
            id,
            "the command is hidden: the catalog lists every command the parser runs".to_string(),
        ));
    }
    if cmd.is_allow_external_subcommands_set() {
        return Err(unsupported(
            id,
            "the command allows external subcommands: an unknown word is refused with OPERATION_NOT_FOUND".to_string(),
        ));
    }
    Ok(())
}

/// Every group and operation below `root`, a group before what is below it, siblings sorted by name. `root` must be built
/// (`Command::build`) so that a parent's global arguments have reached its children.
pub fn nodes(root: &Command) -> Result<Vec<Node<'_>>, Problem> {
    fn walk<'a>(cmd: &'a Command, prefix: &str, out: &mut Vec<Node<'a>>) -> Result<(), Problem> {
        for sub in subcommands(cmd) {
            let id = if prefix.is_empty() {
                sub.get_name().to_string()
            } else {
                format!("{prefix}_{}", sub.get_name())
            };
            check(sub, &id)?;
            let children: Vec<String> = subcommands(sub)
                .iter()
                .map(|child| format!("{id}_{}", child.get_name()))
                .collect();
            out.push(Node {
                id: id.clone(),
                cmd: sub,
                children,
            });
            walk(sub, &id, out)?;
        }
        Ok(())
    }
    check_root(root)?;
    let mut out = Vec::new();
    walk(root, "", &mut out)?;
    Ok(out)
}

fn check_root(root: &Command) -> Result<(), Problem> {
    if root.is_allow_external_subcommands_set() {
        return Err(unsupported(
            "",
            "the root command allows external subcommands: an unknown word is refused with OPERATION_NOT_FOUND".to_string(),
        ));
    }
    Ok(())
}

/// A path that does not resolve: where it stops and what is valid there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unknown {
    /// The words that did resolve.
    pub resolved: Vec<String>,
    /// The word that did not.
    pub word: String,
    /// The valid words at that position (empty after an operation: it takes no sub-path).
    pub expected: Vec<String>,
    /// The valid words nearest to `word`.
    pub suggestions: Vec<String>,
}

impl Unknown {
    /// One sentence naming the first unknown word.
    pub fn message(&self) -> String {
        let at = |word: &str| {
            if self.resolved.is_empty() {
                word.to_string()
            } else {
                format!("{} {word}", self.resolved.join(" "))
            }
        };
        if self.expected.is_empty() {
            format!(
                "`{}` is an operation and takes no sub-path `{}`",
                self.resolved.join(" "),
                self.word
            )
        } else {
            format!(
                "unknown command `{}`; valid here: {}",
                at(&self.word),
                self.expected.join(", ")
            )
        }
    }
}

/// A path that resolved: the root (empty path), a group or an operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    Root,
    Group(Vec<String>),
    Operation(Vec<String>),
}

fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut cur = vec![i + 1];
        for (j, cb) in b.iter().enumerate() {
            cur.push(
                (prev[j] + usize::from(ca != *cb))
                    .min(prev[j + 1] + 1)
                    .min(cur[j] + 1),
            );
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Resolves `words` (each one path word) against the tree: a word is a name or it is unknown (CLI binding 2.1.1, Annex S1
/// item 4).
pub fn resolve(root: &Command, words: &[String]) -> Result<Resolved, Unknown> {
    let mut cmd = root;
    let mut resolved: Vec<String> = Vec::new();
    for word in words {
        let subs = subcommands(cmd);
        match subs.iter().find(|sub| sub.get_name() == word) {
            Some(next) => {
                resolved.push(next.get_name().to_string());
                cmd = next;
            }
            None => {
                let expected: Vec<String> =
                    subs.iter().map(|sub| sub.get_name().to_string()).collect();
                let limit = (word.chars().count() / 3).max(2);
                let mut near: Vec<(usize, &String)> = expected
                    .iter()
                    .map(|name| (distance(word, name), name))
                    .filter(|(d, _)| *d <= limit)
                    .collect();
                near.sort();
                let suggestions = near
                    .into_iter()
                    .take(3)
                    .map(|(_, name)| name.clone())
                    .collect();
                return Err(Unknown {
                    resolved,
                    word: word.clone(),
                    expected,
                    suggestions,
                });
            }
        }
    }
    Ok(match (resolved.is_empty(), subcommands(cmd).is_empty()) {
        (true, _) => Resolved::Root,
        (false, false) => Resolved::Group(resolved),
        (false, true) => Resolved::Operation(resolved),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(str::to_string).collect()
    }

    fn tree() -> Command {
        let mut root = Command::new("tool")
            .subcommand(Command::new("zed").about("z"))
            .subcommand(
                Command::new("finding")
                    .about("f")
                    .subcommand(Command::new("list").about("l"))
                    .subcommand(Command::new("close").about("c"))
                    .subcommand(Command::new("add").about("a")),
            )
            .subcommand(Command::new("alpha").about("a"));
        root.build();
        root
    }

    #[test]
    fn nodes_list_a_group_before_its_operations_with_ids_from_the_words() {
        let root = tree();
        let listed: Vec<String> = nodes(&root)
            .expect("a tree")
            .into_iter()
            .map(|node| node.id)
            .collect();
        assert_eq!(
            listed,
            [
                "alpha",
                "finding",
                "finding_add",
                "finding_close",
                "finding_list",
                "zed"
            ]
        );
    }

    #[test]
    fn a_path_resolves_to_the_root_a_group_or_an_operation_and_an_unknown_word_names_what_is_valid()
    {
        let root = tree();
        assert_eq!(resolve(&root, &[]), Ok(Resolved::Root));
        assert_eq!(
            resolve(&root, &words("finding")),
            Ok(Resolved::Group(words("finding")))
        );
        assert_eq!(
            resolve(&root, &words("finding close")),
            Ok(Resolved::Operation(words("finding close")))
        );
        let unknown =
            resolve(&root, &words("finding clos")).expect_err("a misspelt word is unknown");
        assert_eq!(unknown.expected, words("add close list"));
        assert_eq!(unknown.suggestions, words("close"));
        assert!(
            unknown.message().contains("finding clos"),
            "{}",
            unknown.message()
        );
        let past = resolve(&root, &words("finding close now"))
            .expect_err("an operation takes no sub-path");
        assert!(
            past.expected.is_empty() && past.message().contains("takes no sub-path"),
            "{}",
            past.message()
        );
    }

    #[test]
    fn an_alias_a_hidden_command_and_a_word_outside_the_grammar_are_refused() {
        for (cmd, shape) in [
            (Command::new("run").about("r").alias("go"), "alias"),
            (Command::new("run").about("r").hide(true), "hidden"),
            (Command::new("Run").about("r"), "not a word"),
            (Command::new("run_it").about("r"), "not a word"),
        ] {
            let mut root = Command::new("tool").subcommand(cmd);
            root.build();
            let problem = nodes(&root).expect_err("refused");
            assert!(problem.to_string().contains(shape), "{problem}");
        }
    }
}
