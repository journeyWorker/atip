//! [`Table::project`]: the clap tree and the table, read into the documents of the CLI catalog and the [`Catalog`].

use std::collections::{BTreeMap, BTreeSet};

use clap::{Arg, Command};
use serde_json::{json, Map, Value};

use crate::catalog::{
    derive_input, implied_codes, is_required, name_of, name_of_ref, reserved_argument, schema_refs,
    Catalog,
};
use crate::constraint::clap_constraints;
use crate::doc::{
    errors_doc, warnings_doc, Argument, ArgumentItem, Binding, Constraint, Effect, EntryKind,
    GroupDoc, InputDoc, Level, OperationDoc, Output, SchemasDoc, TreeDoc, TreeEntry, Validator,
};
use crate::error::find_code;
use crate::input::full_arguments;

use super::arg::{self, Rows};
use super::builtin::{schema_row, skills_row};
use super::walk::{nodes, Node};
use super::{Op, Problem, Projection, Table};

fn table_problem(operation: &str, message: impl Into<String>) -> Problem {
    Problem::Table {
        operation: operation.to_string(),
        message: message.into(),
    }
}

fn unsupported(operation: &str, shape: impl Into<String>) -> Problem {
    Problem::Unsupported {
        operation: operation.to_string(),
        argument: None,
        shape: shape.into(),
    }
}

impl Table {
    /// Projects the clap tree `root` and this table onto the documents of the CLI catalog and the [`Catalog`] built from
    /// them. `root` is the tool's whole command, with [`schema_command`](super::schema_command) (and at L2
    /// [`skills_command`](super::skills_command)) among its subcommands; it is cloned and built once. A tree or table the
    /// catalog cannot say is a [`Problem`].
    pub fn project(&self, root: &Command) -> Result<Projection, Problem> {
        project(self, root)
    }
}

/// What the arguments of one operation came to.
struct Leaf {
    items: Vec<ArgumentItem>,
    /// The relations clap reports.
    constraints: Vec<Constraint>,
}

fn has_fields(row: &Op) -> bool {
    row.outputs.iter().any(|output| {
        matches!(
            output,
            Output::Report {
                fields: Some(_),
                ..
            }
        )
    })
}

/// Whether the projected argument says nothing more than the reserved argument of its name (core 4.3.1), whose help is
/// the spec's: it is then named, not defined.
fn is_bare(argument: &Argument, name: &str) -> bool {
    let Some(reserved) = reserved_argument(name) else {
        return false;
    };
    argument.value_type == reserved.value_type
        && argument.repeatable == reserved.repeatable
        && !argument.required
        && argument.default.is_none()
        && argument.default_note.is_none()
        && argument.possible_values.is_empty()
        && argument.cli.is_none()
        && argument.extensions.is_empty()
        && argument.domain
            == reserved
                .minimum
                .map(|minimum| json!({ "minimum": minimum }))
}

fn leaf(
    table: &Table,
    shared: &mut BTreeMap<String, Option<Argument>>,
    id: &str,
    cmd: &Command,
    row: &Op,
) -> Result<Leaf, Problem> {
    let args: Vec<&Arg> = cmd
        .get_arguments()
        .filter(|arg| !arg::is_transport(arg))
        .collect();
    let mut positionals: Vec<&Arg> = args
        .iter()
        .copied()
        .filter(|arg| arg.is_positional())
        .collect();
    positionals.sort_by_key(|arg| arg.get_index().unwrap_or(usize::MAX));
    let fields_output = has_fields(row);
    let mut items = Vec::with_capacity(args.len());
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut fields = false;
    for arg in &args {
        let name = arg::name_of(arg);
        let position = arg.is_positional().then(|| {
            let rank = positionals
                .iter()
                .position(|other| std::ptr::eq(*other, *arg))
                .unwrap_or_default();
            (
                u32::try_from(rank).unwrap_or(u32::MAX),
                rank + 1 == positionals.len(),
            )
        });
        let rows = Rows {
            tool: table.arguments.get(&name),
            op: row.arguments.get(&name),
        };
        if !seen.insert(name.clone()) {
            return Err(unsupported(id, format!("two arguments are named `{name}`")));
        }
        let projected = arg::project(id, arg, name, position, rows)?;
        let argument = projected.argument;
        if argument.name == "fields" && fields_output {
            fields = true;
            continue;
        }
        if is_bare(&argument, &argument.name) {
            items.push(ArgumentItem::Named(argument.name));
            continue;
        }
        if projected.help_missing {
            return Err(Problem::MissingText {
                operation: id.to_string(),
                what: format!("the help of `{}`", argument.name),
            });
        }
        match shared.get_mut(&argument.name) {
            Some(slot) => {
                if let Some(definition) = slot.as_ref() {
                    if *definition == argument {
                        items.push(ArgumentItem::Named(argument.name));
                    } else {
                        items.push(ArgumentItem::Defined(Box::new(argument)));
                    }
                } else {
                    items.push(ArgumentItem::Named(argument.name.clone()));
                    *slot = Some(argument);
                }
            }
            None => items.push(ArgumentItem::Defined(Box::new(argument))),
        }
    }
    if fields_output && !fields {
        return Err(table_problem(
            id,
            "an output declares `fields`, so the operation takes `--fields`, and its command has no such argument",
        ));
    }
    let constraints = clap_constraints(cmd, &|arg| {
        (!arg::is_transport(arg)).then(|| arg::name_of(arg))
    })
    .map_err(|shape| unsupported(id, shape))?;
    Ok(Leaf { items, constraints })
}

/// The text of `cmd`'s `about`.
fn summary(id: &str, cmd: &Command) -> Result<String, Problem> {
    match cmd.get_about().map(ToString::to_string) {
        Some(text) if !text.trim().is_empty() => Ok(text),
        _ => Err(Problem::MissingText {
            operation: id.to_string(),
            what: "the summary (the command's `about`)".to_string(),
        }),
    }
}

/// Whether two constraints state one relation (core 12.5.3, Annex S2 rule 5): the same rule over the same arguments.
fn same_relation(a: &Constraint, b: &Constraint) -> bool {
    fn set(names: &[String]) -> BTreeSet<&str> {
        names.iter().map(String::as_str).collect()
    }
    a.rule == b.rule
        && set(&a.names) == set(&b.names)
        && a.when == b.when
        && set(&a.targets) == set(&b.targets)
}

/// What is wrong with the input document `document` an `examples` or `rejects` entry holds, which must be complete, valid
/// and judged by no constraint broken: its keys are arguments, the required ones are there, no constraint is broken.
fn document_problem(
    document: &Value,
    names: &BTreeSet<&str>,
    required: &[&str],
    declared: &[Argument],
    constraints: &[Constraint],
) -> Option<String> {
    let Some(document) = document.as_object() else {
        return Some("is not a JSON object".to_string());
    };
    if let Some(key) = document.keys().find(|key| !names.contains(key.as_str())) {
        return Some(format!(
            "has the key `{key}`, which is no argument of the operation"
        ));
    }
    if let Some(name) = required.iter().find(|name| !document.contains_key(**name)) {
        return Some(format!("lacks the required argument `{name}`"));
    }
    constraints
        .iter()
        .find(|constraint| constraint.is_broken(declared, document))
        .map(|constraint| {
            format!(
                "breaks the constraint {}",
                serde_json::to_string(constraint).unwrap_or_default()
            )
        })
}

fn operation(
    table: &Table,
    catalog: &Catalog,
    id: &str,
    summary: String,
    row: &Op,
    leaf: Leaf,
    shared: &[Argument],
) -> Result<(OperationDoc, SchemasDoc), Problem> {
    let problem = |message: String| table_problem(id, message);
    if row.idempotency.is_some() != (row.effect != Effect::Read) {
        return Err(problem(
            "`idempotency` is present exactly for a `write` or `destructive` operation (core 12.5)"
                .to_string(),
        ));
    }
    if row.outputs.is_empty() {
        return Err(problem(
            "an operation has an output (core 12.5)".to_string(),
        ));
    }
    let streams = row
        .outputs
        .iter()
        .filter(|output| matches!(output, Output::Stream { .. }))
        .count();
    if streams > 1 {
        return Err(problem(
            "an operation has at most one stream output (core 12.5.4)".to_string(),
        ));
    }
    let batch_output = row
        .outputs
        .iter()
        .any(|output| matches!(output, Output::Report { batch: true, .. }));
    if row.batch.is_some() != batch_output {
        return Err(problem("an operation has a batch output exactly when it accepts a batch (CLI binding 9.2 rule 5)".to_string()));
    }
    if row.batch.is_some() && row.effect == Effect::Destructive {
        return Err(problem(
            "a destructive operation accepts no batch (CLI binding 7.5.1)".to_string(),
        ));
    }
    if row.max_bytes == 0 {
        return Err(problem("`input.maxBytes` is positive".to_string()));
    }
    let input = InputDoc {
        max_bytes: row.max_bytes,
        batch: row.batch.is_some(),
        max_items: row.batch,
    };
    let Leaf {
        items,
        constraints: clap_rules,
    } = leaf;
    // The full argument set and the codes it implies, as the catalog derives them (Annex S2).
    let probe = json!({
        "arguments": serde_json::to_value(&items).expect("arguments serialize"),
        "outputs": serde_json::to_value(&row.outputs).expect("outputs serialize"),
        "input": { "batch": input.batch },
    });
    let full = catalog.full_arguments(&probe);
    let declared = full_arguments(&items, &row.outputs, shared);
    let implied = implied_codes(&probe, &full);
    let names: BTreeSet<&str> = full.iter().map(name_of).collect();
    let required: Vec<&str> = full
        .iter()
        .filter(|argument| is_required(argument))
        .map(name_of)
        .collect();
    if let Some(name) = row
        .arguments
        .keys()
        .find(|name| !names.contains(name.as_str()))
    {
        return Err(problem(format!(
            "the table has a row for the argument `{name}`, which the command does not have"
        )));
    }
    let mut constraints = clap_rules;
    for constraint in &row.constraints {
        if constraints
            .iter()
            .any(|held| same_relation(held, constraint))
        {
            return Err(problem(format!(
                "the relation {} is stated twice: clap reports it already, or the table repeats it (Annex S2 rule 5)",
                serde_json::to_string(constraint).unwrap_or_default()
            )));
        }
        constraints.push(constraint.clone());
    }
    for constraint in &constraints {
        let members = constraint.members();
        if let Some(name) = members.iter().find(|name| !names.contains(**name)) {
            return Err(problem(format!(
                "a constraint names `{name}`, which is no argument of the operation"
            )));
        }
        let enough = if constraint.when.is_some() {
            !constraint.targets.is_empty()
        } else {
            constraint.names.len() >= 2
        };
        if !enough {
            return Err(problem(format!(
                "the constraint {} names too few arguments",
                serde_json::to_string(constraint).unwrap_or_default()
            )));
        }
    }
    let errors: Vec<String> = row
        .errors
        .iter()
        .filter(|code| !implied.contains(&code.as_str()))
        .cloned()
        .collect();
    for code in &errors {
        if find_code(&table.errors, code).is_none() {
            return Err(problem(format!(
                "the error `{code}` is in no row of the tool's error registry"
            )));
        }
    }
    let resolves = |code: &str| implied.contains(&code) || errors.iter().any(|held| held == code);
    for code in constraints
        .iter()
        .filter_map(|constraint| constraint.code.as_deref())
        .chain(
            row.validators
                .iter()
                .map(|(validator, _)| validator.code.as_str()),
        )
    {
        if !resolves(code) {
            return Err(problem(format!(
                "the code `{code}` of a constraint or validator is in the operation's `errors` and is not implied"
            )));
        }
    }
    let mut validators: Vec<Validator> = Vec::with_capacity(row.validators.len());
    let mut rejects: Vec<Vec<Map<String, Value>>> = Vec::with_capacity(row.validators.len());
    for (validator, documents) in &row.validators {
        if let Some(name) = validator
            .arguments
            .iter()
            .find(|name| !names.contains(name.as_str()))
        {
            return Err(problem(format!(
                "a validator names `{name}`, which is no argument of the operation"
            )));
        }
        if documents.is_empty() {
            return Err(problem(format!(
                "the validator on {:?} has no `rejects` (core 12.5.3)",
                validator.arguments
            )));
        }
        let mut list = Vec::with_capacity(documents.len());
        for document in documents {
            if let Some(why) =
                document_problem(document, &names, &required, &declared, &constraints)
            {
                return Err(problem(format!(
                    "a `rejects` document of the validator {:?} {why}",
                    validator.arguments
                )));
            }
            if row.examples.contains(document) {
                return Err(problem(format!(
                    "a `rejects` document of the validator {:?} is also an example",
                    validator.arguments
                )));
            }
            if let Value::Object(map) = document {
                list.push(map.clone());
            }
        }
        validators.push(validator.clone());
        rejects.push(list);
    }
    if row.examples.is_empty() {
        return Err(problem(
            "an operation has an example (core 12.5)".to_string(),
        ));
    }
    let mut examples = Vec::with_capacity(row.examples.len());
    for example in &row.examples {
        if let Some(why) = document_problem(example, &names, &required, &declared, &constraints) {
            return Err(problem(format!("the example {example} {why}")));
        }
        if let Value::Object(map) = example {
            examples.push(map.clone());
        }
    }
    // The schemas the outputs reach: the operation's own win over the tool's.
    let mut roots: Vec<String> = Vec::new();
    for output in &row.outputs {
        let (schema_ref, event_ref) = match output {
            Output::Report { schema_ref, .. } | Output::Artifact { schema_ref, .. } => {
                (schema_ref, None)
            }
            Output::Stream {
                schema_ref,
                event_ref,
                ..
            } => (schema_ref, Some(event_ref)),
        };
        for reference in std::iter::once(schema_ref).chain(event_ref) {
            if !reference.starts_with("#/schemas/") {
                return Err(problem(format!(
                    "the reference `{reference}` is not `#/schemas/<Name>` (core 12.5.4)"
                )));
            }
            roots.push(name_of_ref(reference).to_string());
        }
    }
    let lookup = |name: &str| row.schemas.get(name).or_else(|| table.schemas.get(name));
    let mut reached: BTreeSet<String> = BTreeSet::new();
    let mut todo = roots.clone();
    while let Some(name) = todo.pop() {
        if name == "Input" {
            return Err(problem("`Input` is the derived input schema: no output or schema refers to it by name (Annex S2 rule 2)".to_string()));
        }
        let Some(schema) = lookup(&name) else {
            return Err(problem(format!(
                "`#/schemas/{name}` is referred to and no schema of that name is in the table"
            )));
        };
        if !reached.contains(&name) {
            todo.extend(schema_refs(schema));
            reached.insert(name);
        }
    }
    if let Some(name) = row
        .schemas
        .keys()
        .find(|name| !reached.contains(name.as_str()))
    {
        return Err(problem(format!(
            "the schema `{name}` of the operation is reached by none of its outputs"
        )));
    }
    let mut schemas = Map::new();
    for name in &reached {
        if let Some(schema) = lookup(name) {
            schemas.insert(name.clone(), schema.clone());
        }
    }
    schemas.insert("Input".to_string(), derive_input(&full));
    let doc = OperationDoc {
        operation: id.to_string(),
        summary,
        effect: row.effect,
        idempotency: row.idempotency,
        effect_note: row.effect_note.clone(),
        monitor: row.monitor.clone(),
        arguments: items,
        constraints,
        validators,
        errors,
        outputs: row.outputs.clone(),
        input,
        examples,
        extensions: row.extensions.clone(),
    };
    Ok((
        doc,
        SchemasDoc {
            operation: id.to_string(),
            schemas,
            rejects,
        },
    ))
}

fn project(table: &Table, root: &Command) -> Result<Projection, Problem> {
    if let Some(defect) = table.defects.first() {
        return Err(table_problem("", defect.clone()));
    }
    let mut root = root.clone();
    root.build();
    let nodes = nodes(&root)?;
    let leaves: BTreeSet<&str> = nodes
        .iter()
        .filter(|node| !node.is_group())
        .map(|node| node.id.as_str())
        .collect();

    // The rows: the tool's, and the crate's for `schema` and `skills_show`.
    for reserved in ["schema", "skills_show"] {
        if table.operations.contains_key(reserved) {
            return Err(table_problem(
                reserved,
                "the crate supplies this operation: the table has no row for it (core 12.1, 12.8)",
            ));
        }
    }
    for node in &nodes {
        let word = node.id.split('_').next().unwrap_or_default();
        let under = node.id != word;
        let reserved = match word {
            "schema" => under || node.is_group(),
            "skills" => table.level == Level::L1 || (under && node.id != "skills_show"),
            _ => false,
        };
        if reserved {
            return Err(unsupported(
                &node.id,
                "`schema` is the one operation of its name, and `skills` the group of `skills_show` (L2): a tool defines nothing else under them (core 4.1.3)",
            ));
        }
    }
    if !leaves.contains("schema") {
        return Err(table_problem(
            "schema",
            "the tree has no `schema` command: add `project::schema_command()` (core 12.1)",
        ));
    }
    let Some(example) = table
        .schema_example
        .as_deref()
        .filter(|id| leaves.contains(id))
    else {
        return Err(table_problem(
            "schema",
            "`Table::schema_example` names an operation of the tool, for the examples of `schema`",
        ));
    };
    let schema_op = schema_row(example);
    let skills_op = if table.level == Level::L2 {
        if !leaves.contains("skills_show") {
            return Err(table_problem(
                "skills_show",
                "an L2 tree has the guide operation: add `project::skills_command()` (core 12.8)",
            ));
        }
        let Some((not_found, example)) = &table.guide else {
            return Err(table_problem("skills_show", "`Table::guides` gives the code `skills_show` refuses an unknown guide with, and the name of one guide"));
        };
        Some(skills_row(not_found, example))
    } else {
        None
    };
    let mut rows: BTreeMap<&str, &Op> = table
        .operations
        .iter()
        .map(|(id, row)| (id.as_str(), row))
        .collect();
    rows.insert("schema", &schema_op);
    if let Some(row) = &skills_op {
        rows.insert("skills_show", row);
    }
    if let Some(id) = leaves.iter().find(|id| !rows.contains_key(**id)) {
        return Err(table_problem(id, "the command has no row in the table"));
    }
    if let Some(id) = rows.keys().find(|id| !leaves.contains(**id)) {
        return Err(table_problem(
            id,
            "the table has a row for an operation the command tree does not have",
        ));
    }
    if let Some(group) = table.group_extensions.keys().find(|group| {
        !nodes
            .iter()
            .any(|node| node.is_group() && node.id == **group)
    }) {
        return Err(table_problem(
            group,
            "the table has extensions for a group the command tree does not have",
        ));
    }
    for node in &nodes {
        if !table.path_shape.is_empty() && node.id.split('_').count() > table.path_shape.len() {
            return Err(unsupported(
                &node.id,
                format!(
                    "the id has more words than `pathShape` has labels ({}, Annex S2 rule 16)",
                    table.path_shape.len()
                ),
            ));
        }
    }

    // The shared arguments: the root's global ones, then the table's.
    let mut shared: BTreeMap<String, Option<Argument>> = BTreeMap::new();
    let mut shared_order: Vec<String> = Vec::new();
    for arg in root.get_arguments().filter(|arg| !arg::is_transport(arg)) {
        if !arg.is_global_set() {
            return Err(unsupported(
                "",
                format!(
                    "the root command has the argument `{}`, which is not global: an argument is an operation's, or global to every one",
                    arg::name_of(arg)
                ),
            ));
        }
        shared_order.push(arg::name_of(arg));
    }
    for name in &table.share {
        if !shared_order.contains(name) {
            shared_order.push(name.clone());
        }
    }
    for name in &shared_order {
        if reserved_argument(name).is_some() {
            return Err(table_problem(
                "",
                format!("`{name}` is a reserved argument: it is not shared (core 4.3.1)"),
            ));
        }
        shared.insert(name.clone(), None);
    }

    // Pass 1: each operation's arguments and relations; a group takes none of its own.
    let mut leaf_of: BTreeMap<&str, Leaf> = BTreeMap::new();
    for node in &nodes {
        if node.is_group() {
            if let Some(arg) = node
                .cmd
                .get_arguments()
                .find(|arg| !arg::is_transport(arg) && !arg.is_global_set())
            {
                return Err(unsupported(
                    &node.id,
                    format!(
                        "a group takes no argument of its own, and has `{}` (core 4.1.2)",
                        arg::name_of(arg)
                    ),
                ));
            }
            continue;
        }
        let row = rows[node.id.as_str()];
        leaf_of.insert(&node.id, leaf(table, &mut shared, &node.id, node.cmd, row)?);
    }
    let mut tree_arguments = Vec::with_capacity(shared_order.len());
    for name in &shared_order {
        match shared.remove(name).flatten() {
            Some(argument) => tree_arguments.push(argument),
            None => {
                return Err(table_problem(
                    "",
                    format!(
                        "the shared argument `{name}` is named by no operation (Annex S2 rule 15)"
                    ),
                ))
            }
        }
    }

    // The tree and the groups.
    let mut entries: Vec<TreeEntry> = Vec::with_capacity(nodes.len());
    for node in &nodes {
        let text = summary(&node.id, node.cmd)?;
        entries.push(TreeEntry {
            operation: node.id.clone(),
            summary: text,
            kind: if node.is_group() {
                EntryKind::Group
            } else {
                EntryKind::Operation(rows[node.id.as_str()].effect)
            },
        });
    }
    let entry_of: BTreeMap<&str, &TreeEntry> = entries
        .iter()
        .map(|entry| (entry.operation.as_str(), entry))
        .collect();
    let groups: Vec<GroupDoc> = nodes
        .iter()
        .filter(|node| node.is_group())
        .map(|node: &Node<'_>| GroupDoc {
            operation: node.id.clone(),
            summary: entry_of[node.id.as_str()].summary.clone(),
            operations: node
                .children
                .iter()
                .map(|child| entry_of[child.as_str()].clone())
                .collect(),
            extensions: table
                .group_extensions
                .get(&node.id)
                .cloned()
                .unwrap_or_default(),
        })
        .collect();
    let tree = TreeDoc {
        binding: Binding::Cli,
        level: table.level,
        path_shape: table.path_shape.clone(),
        arguments: tree_arguments,
        query: None,
        operations: entries.clone(),
        extensions: table.extensions.clone(),
    };
    let mut catalog = Catalog::new(table.tool.clone(), table.tool_version.clone());
    catalog.insert(serde_json::to_value(&tree).expect("the tree serializes"));
    for group in &groups {
        catalog.insert(serde_json::to_value(group).expect("a group serializes"));
    }

    // Pass 2: each operation's documents.
    let mut operations = Vec::with_capacity(leaves.len());
    let mut schemas = Vec::with_capacity(leaves.len());
    for node in nodes.iter().filter(|node| !node.is_group()) {
        let Some(leaf) = leaf_of.remove(node.id.as_str()) else {
            continue;
        };
        let (doc, answer) = operation(
            table,
            &catalog,
            &node.id,
            entry_of[node.id.as_str()].summary.clone(),
            rows[node.id.as_str()],
            leaf,
            &tree.arguments,
        )?;
        catalog.insert(serde_json::to_value(&doc).expect("an operation serializes"));
        catalog.insert(serde_json::to_value(&answer).expect("schemas serialize"));
        operations.push(doc);
        schemas.push(answer);
    }
    for doc in &operations {
        if let Some(monitor) = &doc.monitor {
            if rows.get(monitor.as_str()).map(|row| row.effect) != Some(Effect::Read) {
                return Err(table_problem(&doc.operation, format!("`async.monitor` names `{monitor}`, which is no `read` operation of the tool (Annex S2 rule 6)")));
            }
        }
    }
    catalog.insert(errors_doc(&table.errors));
    catalog.insert(warnings_doc(&table.warnings));
    Ok(Projection {
        tree,
        groups,
        operations,
        schemas,
        catalog,
    })
}
