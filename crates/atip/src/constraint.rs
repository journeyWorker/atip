//! The relations clap states, as the `constraints` of an operation (ATIP-0023 1.1, approaches/rust.md 4.2).
//!
//! What clap says through its public getters is read here: `conflicts_with` (an `atMostOne`) and `ArgGroup`s (a required
//! group that takes one member is an `exactlyOne`, one that takes several an `atLeastOne`, an optional one that takes one
//! member an `atMostOne`). What clap keeps private (`requires`, `required_unless_present`, `required_if_eq`) and what a
//! handler enforces are the tool's table: [`doc::Constraint`](crate::doc::Constraint) builds those rules, and a test of the
//! tool drives each through the real parser. [`doc::Constraint::is_broken`](crate::doc::Constraint::is_broken) judges a
//! document against any of them.

use std::collections::BTreeSet;

use clap::{Arg, ArgAction, Command};

use crate::doc::Constraint;

/// The relations of `cmd` clap reports, as constraints stated once, members in the command's declaration order.
///
/// `name` gives the name a relation's argument has in the catalog, or `None` for an argument no catalog lists (clap's own
/// `--help`, the transport flags `--json` and `--input`); a relation that names one of those cannot be said and is an
/// error. `cmd` must be built (`Command::build`) so that its groups hold their members.
pub fn clap_constraints(
    cmd: &Command,
    name: &dyn Fn(&Arg) -> Option<String>,
) -> Result<Vec<Constraint>, String> {
    let args: Vec<&Arg> = cmd
        .get_arguments()
        .filter(|arg| {
            !matches!(
                arg.get_action(),
                ArgAction::Help | ArgAction::HelpShort | ArgAction::HelpLong | ArgAction::Version
            )
        })
        .collect();
    let position = |id: &str| args.iter().position(|arg| arg.get_id() == id);
    let name_at = |at: usize| {
        name(args[at]).ok_or_else(|| {
            format!(
                "`{}` is in a relation clap reports, and the catalog lists no such argument",
                args[at].get_id()
            )
        })
    };
    let mut rules = Vec::new();
    let mut grouped: BTreeSet<(usize, usize)> = BTreeSet::new();
    for group in cmd.get_groups() {
        let mut members: Vec<usize> = group
            .get_args()
            .filter_map(|id| position(id.as_str()))
            .collect();
        members.sort_unstable();
        let multiple = (*group).clone().is_multiple();
        let kind: fn(Vec<String>) -> Constraint = match (group.is_required_set(), multiple) {
            (true, false) => Constraint::exactly_one::<Vec<String>, String>,
            (true, true) => Constraint::at_least_one::<Vec<String>, String>,
            (false, false) => Constraint::at_most_one::<Vec<String>, String>,
            (false, true) => continue,
        };
        if !multiple {
            for (a, first) in members.iter().enumerate() {
                for second in &members[a + 1..] {
                    grouped.insert((*first, *second));
                }
            }
        }
        if members.len() >= 2 {
            let names = members
                .iter()
                .map(|at| name_at(*at))
                .collect::<Result<Vec<_>, _>>()?;
            rules.push(kind(names));
        }
    }
    let mut pairs: BTreeSet<(usize, usize)> = BTreeSet::new();
    for (at, arg) in args.iter().enumerate() {
        for other in cmd.get_arg_conflicts_with(arg) {
            if let Some(other_at) = position(other.get_id().as_str()) {
                let pair = (at.min(other_at), at.max(other_at));
                if pair.0 != pair.1 && !grouped.contains(&pair) {
                    pairs.insert(pair);
                }
            }
        }
    }
    // Arguments that conflict with each other all the way round are one `atMostOne` (`schema`'s six selectors); a pair that
    // does not extend is an `atMostOne` of two (ATIP-0023 1.1).
    for clique in maximal_cliques(args.len(), &pairs) {
        let names = clique
            .iter()
            .map(|at| name_at(*at))
            .collect::<Result<Vec<_>, _>>()?;
        rules.push(Constraint::at_most_one(names));
    }
    Ok(rules)
}

/// The maximal sets of vertices (`0..count`) every two of which are joined by an edge in `edges`, each in ascending order,
/// the sets in ascending order of their first members (Bron-Kerbosch over a graph of a few dozen vertices at most).
fn maximal_cliques(count: usize, edges: &BTreeSet<(usize, usize)>) -> Vec<Vec<usize>> {
    let joined = |a: usize, b: usize| edges.contains(&(a.min(b), a.max(b)));
    fn grow(
        joined: &dyn Fn(usize, usize) -> bool,
        current: &mut Vec<usize>,
        mut candidates: Vec<usize>,
        mut excluded: Vec<usize>,
        out: &mut Vec<Vec<usize>>,
    ) {
        if candidates.is_empty() && excluded.is_empty() {
            if current.len() >= 2 {
                out.push(current.clone());
            }
            return;
        }
        while let Some(vertex) = candidates.first().copied() {
            let next_candidates: Vec<usize> = candidates
                .iter()
                .copied()
                .filter(|other| joined(vertex, *other))
                .collect();
            let next_excluded: Vec<usize> = excluded
                .iter()
                .copied()
                .filter(|other| joined(vertex, *other))
                .collect();
            current.push(vertex);
            grow(joined, current, next_candidates, next_excluded, out);
            current.pop();
            candidates.remove(0);
            excluded.push(vertex);
        }
    }
    let mut out = Vec::new();
    grow(
        &joined,
        &mut Vec::new(),
        (0..count).collect(),
        Vec::new(),
        &mut out,
    );
    for clique in &mut out {
        clique.sort_unstable();
    }
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use clap::ArgGroup;

    use crate::doc::Rule;
    use crate::id;

    use super::*;

    fn command() -> Command {
        let mut cmd = Command::new("tool").subcommand(
            Command::new("run")
                .about("Runs")
                .arg(
                    Arg::new("check")
                        .long("check")
                        .action(ArgAction::SetTrue)
                        .conflicts_with_all(["policy", "quiet"]),
                )
                .arg(
                    Arg::new("policy")
                        .long("policy")
                        .conflicts_with("no_policy"),
                )
                .arg(
                    Arg::new("no_policy")
                        .long("no-policy")
                        .action(ArgAction::SetTrue),
                )
                .arg(Arg::new("quiet").long("quiet").action(ArgAction::SetTrue))
                .arg(Arg::new("upstream").long("upstream"))
                .arg(Arg::new("original").long("original"))
                .arg(Arg::new("a").long("a"))
                .arg(Arg::new("b").long("b"))
                .arg(Arg::new("tag").long("tag"))
                .arg(Arg::new("team").long("team"))
                .group(
                    ArgGroup::new("provenance")
                        .args(["upstream", "original"])
                        .required(true)
                        .multiple(false),
                )
                .group(
                    ArgGroup::new("some")
                        .args(["a", "b"])
                        .required(true)
                        .multiple(true),
                )
                .group(
                    ArgGroup::new("one_of")
                        .args(["tag", "team"])
                        .multiple(false),
                ),
        );
        cmd.build();
        cmd
    }

    #[test]
    fn clap_conflicts_and_groups_are_constraints_stated_once_in_catalog_names() {
        let cmd = command();
        let rules = clap_constraints(cmd.find_subcommand("run").expect("run"), &|arg| {
            Some(id::clap_argument_name(arg))
        })
        .expect("relations clap reports");
        let shown: Vec<(Rule, Vec<String>)> = rules
            .iter()
            .map(|rule| (rule.rule, rule.names.clone()))
            .collect();
        let names = |words: &[&str]| {
            words
                .iter()
                .map(|word| (*word).to_string())
                .collect::<Vec<_>>()
        };
        for expected in [
            (Rule::ExactlyOne, names(&["upstream", "original"])),
            (Rule::AtLeastOne, names(&["a", "b"])),
            (Rule::AtMostOne, names(&["tag", "team"])),
            (Rule::AtMostOne, names(&["check", "policy"])),
            (Rule::AtMostOne, names(&["check", "quiet"])),
            (Rule::AtMostOne, names(&["policy", "noPolicy"])),
        ] {
            assert!(shown.contains(&expected), "{expected:?} not in {shown:?}");
        }
        assert!(
            !shown.contains(&(Rule::AtMostOne, names(&["upstream", "original"]))),
            "the group's pair is stated by its exactlyOne: {shown:?}"
        );
        assert_eq!(shown.len(), 6, "{shown:?}");
    }

    #[test]
    fn a_relation_with_an_argument_the_catalog_does_not_list_is_an_error() {
        let cmd = command();
        let error = clap_constraints(cmd.find_subcommand("run").expect("run"), &|arg| {
            (arg.get_id() != "quiet").then(|| id::clap_argument_name(arg))
        })
        .expect_err("`quiet` is in a conflict");
        assert!(error.contains("quiet"), "{error}");
    }
}
