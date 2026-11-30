//! The operations the crate supplies: `schema` (core 12.1) and `skills_show` (core 12.8), with their clap commands, and the
//! line `--help` opens with (CLI binding 5.1.3).
//!
//! A tool adds [`schema_command`] (and, at L2, [`skills_command`]) to its root command and writes no document for them: the
//! projection reads their arguments from the clap command and takes their constraints, outputs, schemas and examples from
//! here, exactly as the `acme` reference shows them (`examples/2/core/schema-*-acme.schema.json`,
//! `schema-*-acme.skills_show.json`).

use clap::{Arg, ArgAction, ArgGroup, Command};
use serde_json::json;

use crate::doc::{Constraint, Level};
use crate::schema::ID_BASE;

use super::{ArgRow, Op};

/// The `schema` command (CLI binding 5.2): `schema [OPERATION] [--schemas] [--errors] [--error CODE] [--warnings]
/// [--warning CODE] [--search TASK]`. The selectors exclude one another.
pub fn schema_command() -> Command {
    let flag = |name: &'static str, help: &'static str| {
        Arg::new(name)
            .long(name)
            .action(ArgAction::SetTrue)
            .help(help)
    };
    let code = |name: &'static str, help: &'static str| {
        Arg::new(name).long(name).value_name("CODE").help(help)
    };
    Command::new("schema")
        .about("Describe the tool: its operations, arguments, schemas and errors")
        .arg(Arg::new("operation").help("An operation or a group; without it, the tree"))
        .arg(flag(
            "schemas",
            "The JSON Schemas of the operation: its input and its outputs",
        ))
        .arg(flag("errors", "The error registry"))
        .arg(code("error", "One entry of the error registry, by code"))
        .arg(flag("warnings", "The warning registry"))
        .arg(code(
            "warning",
            "One entry of the warning registry, by code",
        ))
        .arg(
            Arg::new("search")
                .long("search")
                .value_name("TASK")
                .help("Operations ranked for a task"),
        )
        .group(
            ArgGroup::new("selector")
                .args([
                    "operation",
                    "errors",
                    "error",
                    "warnings",
                    "warning",
                    "search",
                ])
                .multiple(false),
        )
}

/// The `skills` group with its `show` command (CLI binding 5.3): `skills show [NAME] [--full]`. Added at L2.
pub fn skills_command() -> Command {
    Command::new("skills")
        .about("Guides for agents: show")
        .subcommand(
            Command::new("show")
                .about("Show the guide for agents")
                .arg(
                    Arg::new("name")
                        .help("The guide; without it, the default guide, which lists every guide"),
                )
                .arg(
                    Arg::new("full")
                        .long("full")
                        .action(ArgAction::SetTrue)
                        .help("Include the full material"),
                ),
        )
}

/// The table row of `schema`: `example` is an operation of the tool the examples name.
pub fn schema_row(example: &str) -> Op {
    Op::read()
        .constraint(Constraint::requires("schemas", Vec::new(), ["operation"]))
        .report("SchemaAnswer")
        .schema(
            "SchemaAnswer",
            json!({ "$ref": format!("{ID_BASE}catalog.schema.json#/$defs/data") }),
        )
        .example(json!({}))
        .example(json!({ "operation": example }))
        .example(json!({ "operation": example, "schemas": true }))
        .example(json!({ "errors": true }))
}

/// The table row of `skills_show`: `not_found` is the code an unknown guide name is refused with, `example` the name of one
/// guide.
pub fn skills_row(not_found: &str, example: &str) -> Op {
    Op::read()
        .errors([not_found])
        .report("Guide")
        .schema(
            "Guide",
            json!({ "$ref": format!("{ID_BASE}guide.schema.json") }),
        )
        .argument(
            "name",
            ArgRow::new().domain(json!({ "pattern": "^[a-z][a-z0-9-]*$" })),
        )
        .example(json!({}))
        .example(json!({ "name": example }))
}

/// The first line of `--help` (CLI binding 5.1.3): it names `<tool> schema --json` and, at L2, `<tool> skills show`.
pub fn help_line(tool: &str, level: Level) -> String {
    match level {
        Level::L1 => format!("Agents: \"{tool} schema --json\" describes every operation."),
        Level::L2 => format!(
            "Agents: \"{tool} schema --json\" describes every operation; \"{tool} skills show\" is the guide."
        ),
    }
}

/// `cmd` and every command below it with [`help_line`] as the first line of its `--help`. Call it on the finished root
/// command.
pub fn point_help_at_schema(cmd: Command, tool: &str, level: Level) -> Command {
    fn point(cmd: Command, line: &str) -> Command {
        cmd.before_help(line.to_string())
            .mut_subcommands(|sub| point(sub, line))
    }
    point(cmd, &help_line(tool, level))
}
