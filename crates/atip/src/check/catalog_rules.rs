//! The catalog (Annex S2 and the rules of each binding's catalog): the tree, the operations and their arguments, the
//! domains (Annex V), the `fields` of an output (Annex F), the `schemas` answers and the registries.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::iregexp::iregexp_problem;
use super::input::input_problems;
use super::json::{
    has, is_identifier, is_true, list, members, pointer_tokens, same, text, texts,
};
use super::validator::{rejection, user_validator};
use crate::catalog::{
    cut_node, derive_input, implied_codes, is_repeatable, name_of_ref, output_refs, path_segments,
    reach, reserved_argument, value_schema, value_type_of, Catalog, SAFE_INTEGER,
};
use crate::condition::registration_problem;

/// The code names of atip/1 that atip/2 no longer has: a tool that uses one is refused, never an alias (core 6.4).
pub(crate) const RETIRED_CODES: [&str; 4] =
    ["USAGE", "UNKNOWN_COMMAND", "COMMAND_REQUIRED", "OPERATION_REUSED"];

/// Core codes every `errors` answer holds; the codes of a feature an operation offers are added by [`required_codes`].
const ALWAYS_CODES: [&str; 6] = [
    "INPUT_INVALID",
    "INPUT_TOO_LARGE",
    "OPERATION_NOT_FOUND",
    "OPERATION_REQUIRED",
    "AUTHENTICATION_REQUIRED",
    "INTERNAL",
];

/// The names no operation defines an argument under (core 4.3).
const FORBIDDEN_NAMES: [&str; 4] = ["json", "input", "help", "version"];

const NUMERIC_KEYWORDS: [&str; 5] = [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
];
const STRING_KEYWORDS: [&str; 3] = ["minLength", "maxLength", "pattern"];
const STRUCTURAL_KEYWORDS: [&str; 7] = [
    "type",
    "enum",
    "const",
    "properties",
    "required",
    "additionalProperties",
    "items",
];
const DOMAIN_ANNOTATIONS: [&str; 4] = ["title", "description", "$comment", "format"];

/// The keywords a domain of a value type may use (Annex V1); `None` for a type that has no domain.
fn domain_keywords(value_type: &str) -> Option<Vec<&'static str>> {
    match value_type {
        "integer" | "number" => Some(NUMERIC_KEYWORDS.to_vec()),
        "string" | "path" => Some(STRING_KEYWORDS.to_vec()),
        "json" => Some(
            NUMERIC_KEYWORDS
                .iter()
                .chain(&STRING_KEYWORDS)
                .chain(&STRUCTURAL_KEYWORDS)
                .copied()
                .collect(),
        ),
        _ => None,
    }
}

/// Annex V: a domain keeps to its value type's profile; patterns have the I-Regexp form; integer bounds are safe.
fn domain_problems(
    value_type: &str,
    domain: &Map<String, Value>,
    place: &str,
    out: &mut Vec<String>,
    nested: bool,
) {
    let Some(allowed) = domain_keywords(value_type) else {
        out.push(format!("{place}: a {value_type} argument has no domain"));
        return;
    };
    for (key, value) in domain {
        if DOMAIN_ANNOTATIONS.contains(&key.as_str()) {
            continue;
        }
        if !allowed.contains(&key.as_str()) {
            out.push(format!(
                "{place}: domain keyword {key} is outside the profile of {value_type} (Annex V1)"
            ));
            continue;
        }
        if key == "pattern" {
            let pattern = text(value);
            let body = (pattern.starts_with('^') && pattern.ends_with('$') && pattern.len() >= 2)
                .then(|| &pattern[1..pattern.len() - 1]);
            let problem = match body {
                None => Some("is not ^…$".to_string()),
                Some(body) => iregexp_problem(body),
            };
            if let Some(problem) = problem {
                out.push(format!("{place}: pattern {pattern} {problem} (Annex V2)"));
            }
        }
        if value_type == "integer"
            && NUMERIC_KEYWORDS.contains(&key.as_str())
            && key != "multipleOf"
            && value
                .as_f64()
                .is_none_or(|number| number.abs() > SAFE_INTEGER as f64)
        {
            out.push(format!(
                "{place}: integer bound {key} {} is outside ±(2^53-1) (Annex V3)",
                text(value)
            ));
        }
        if value_type == "json" {
            if !nested && key == "properties" {
                for (name, child) in members(value) {
                    if let Some(child) = child.as_object() {
                        domain_problems("json", child, &format!("{place}.{name}"), out, true);
                    }
                }
            }
            if matches!(key.as_str(), "items" | "additionalProperties") {
                if let Some(child) = value.as_object() {
                    domain_problems("json", child, &format!("{place}.{key}"), out, true);
                }
            }
        }
    }
}

/// The codes an operation document must leave implied and the registry must hold, for the features the catalog offers
/// (core 6.5.1, 12.5.2).
fn required_codes(catalog: &Catalog) -> Vec<String> {
    let mut codes: Vec<String> = ALWAYS_CODES.iter().map(ToString::to_string).collect();
    let mut add = |code: &str| {
        if !codes.iter().any(|known| known == code) {
            codes.push(code.to_string());
        }
    };
    for operation in catalog.operations.values() {
        for code in implied_codes(operation, &catalog.full_arguments(operation)) {
            if code != "INPUT_CONFLICT" && code != "BATCH_INCOMPLETE" {
                add(code);
            }
        }
    }
    for operation in catalog.operations.values() {
        if is_true(&operation["input"]["batch"]) {
            add("BATCH_INCOMPLETE");
        }
    }
    codes
}

/// The element schema of an argument's `default` or `in` value, rejecting `value`, or `None`.
fn element_rejection(argument: &Value, value: &Value) -> Option<String> {
    rejection(&value_schema(argument), value)
}

/// The rules over one argument (core 4.2, 4.3; Annex S2 rules 9 and 15, Annex V; the CLI binding's `cli` members).
fn argument_problems(catalog: &Catalog, argument: &Value, place: &str, out: &mut Vec<String>) {
    let name = text(&argument["name"]);
    let name = &*name;
    let value_type = value_type_of(argument);
    let repeatable = is_repeatable(argument);
    let binding = catalog.binding();
    if name.ends_with("Id") {
        out.push(format!(
            "{place}: argument {name} ends in Id (core: operation identity)"
        ));
    }
    if FORBIDDEN_NAMES.contains(&name) {
        out.push(format!(
            "{place}: no operation defines an argument named {name}"
        ));
    }
    if let Some(reserved) = reserved_argument(name) {
        if value_type != reserved.value_type.as_str() || repeatable != reserved.repeatable {
            out.push(format!(
                "{place}: reserved argument {name} has its fixed shape ({}{}), not {value_type}",
                reserved.value_type.as_str(),
                if reserved.repeatable { ", repeatable" } else { "" }
            ));
        }
        if let Some(minimum) = reserved.minimum {
            let kept = argument["domain"]
                .as_object()
                .and_then(|domain| domain.get("minimum"))
                .is_some_and(|found| same(found, &Value::from(minimum)));
            if !kept {
                out.push(format!(
                    "{place}: reserved argument {name} keeps the domain {{\"minimum\":{minimum}}}"
                ));
            }
        }
    }
    let has_default = has(argument, "default");
    if value_type == "boolean"
        && (has_default || is_true(&argument["required"]) || repeatable)
    {
        out.push(format!(
            "{place}: a boolean argument is never required or repeatable and has no default"
        ));
    }
    if is_true(&argument["required"]) && has_default {
        out.push(format!("{place}: a required argument has no default"));
    }
    let defaults: Vec<&Value> = match argument.get("default") {
        None => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(single) => vec![single],
    };
    if value_type == "enum" {
        let values = list(&argument["possibleValues"]);
        for default in &defaults {
            if !values.iter().any(|value| same(value, default)) {
                out.push(format!(
                    "{place}: default {} is not in possibleValues",
                    text(default)
                ));
            }
        }
    }
    let each_default: Vec<&Value> = match argument.get("default") {
        Some(Value::Array(items)) if repeatable => items.iter().collect(),
        Some(single) if !repeatable => vec![single],
        _ => Vec::new(),
    };
    if let Some(domain) = argument["domain"].as_object() {
        domain_problems(value_type, domain, place, out, false);
        if !argument["default"].is_null() {
            for default in each_default {
                if let Some(why) = element_rejection(argument, default) {
                    out.push(format!(
                        "{place}: default {default} is outside the domain ({why})"
                    ));
                }
            }
        }
    } else if has_default {
        for default in each_default {
            if let Some(why) = element_rejection(argument, default) {
                out.push(format!(
                    "{place}: default {default} does not fit the value type ({why})"
                ));
            }
        }
    }
    if let Some(cli) = argument.get("cli").filter(|cli| cli.is_object()) {
        if binding != "cli" {
            out.push(format!(
                "{place}: a catalog served by {binding} carries no cli member (Annex S2 rule 17)"
            ));
        }
        if is_true(&cli["variadic"]) && (!has(cli, "position") || !repeatable) {
            out.push(format!(
                "{place}: cli.variadic needs cli.position and a repeatable argument"
            ));
        }
        if is_true(&cli["count"]) && (value_type != "integer" || repeatable) {
            out.push(format!(
                "{place}: cli.count is for a single integer argument"
            ));
        }
        if is_true(&cli["commaList"]) {
            if !repeatable
                || !["string", "integer", "number", "path", "enum"].contains(&value_type)
            {
                out.push(format!(
                    "{place}: cli.commaList needs a repeatable string, integer, number, path or enum argument"
                ));
            }
            if list(&argument["possibleValues"])
                .iter()
                .any(|value| text(value).contains(','))
            {
                out.push(format!("{place}: a comma list's values hold no comma"));
            }
            if let Some(pattern) = argument["domain"]["pattern"].as_str() {
                if admits_comma(pattern) {
                    out.push(format!(
                        "{place}: a comma list's pattern must not admit a comma"
                    ));
                }
            }
        }
    }
    if value_type == "path" && binding == "http" {
        out.push(format!(
            "{place}: an HTTP catalog has no path argument (no shared file system)"
        ));
    }
    if value_type == "path" && binding == "mcp" && !catalog.stdio {
        out.push(format!(
            "{place}: an MCP catalog not served over stdio has no path argument"
        ));
    }
}

/// Whether a comma list's pattern may admit a comma (CLI binding 4.6): it holds `,`, `[^`, `\S` or `.*`, and does not
/// start with a class of lower-case letters, digits and hyphens.
fn admits_comma(pattern: &str) -> bool {
    let suspect = [",", "[^", "\\S", ".*"]
        .iter()
        .any(|part| pattern.contains(part));
    let closed = pattern.strip_prefix("^[").is_some_and(|rest| {
        rest.trim_start_matches(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            .starts_with(']')
    });
    suspect && !closed
}

/// Annex F: the declared `fields` of an output are consistent: its default and kept paths, its records, every path
/// (`output` is the output document, `schemas` the `schemas` of the operation's answer).
fn fields_problems(
    output: &Value,
    schemas: &Map<String, Value>,
    place: &str,
    problems: &mut Vec<String>,
) {
    let fields = &output["fields"];
    let paths = texts(&fields["paths"]);
    let keep = texts(&fields["keep"]);
    for path in texts(&fields["default"]) {
        if !paths.contains(&path) {
            problems.push(format!(
                "{place}: default path {path} is not in paths (Annex S2 rule 10)"
            ));
        }
    }
    for path in &keep {
        if paths.contains(path) {
            problems.push(format!(
                "{place}: {path} is both kept and selectable (Annex S2 rule 10)"
            ));
        }
    }
    let Some(root) = schemas.get(name_of_ref(&text(&output["schemaRef"]))) else {
        return;
    };
    let mut current = cut_node(schemas, Some(root));
    let records = text(&fields["records"]);
    for token in pointer_tokens(&records) {
        let next = current
            .and_then(|node| node["properties"].as_object())
            .and_then(|properties| properties.get(&token));
        current = next.and_then(|node| cut_node(schemas, Some(node)));
        if current.is_none() {
            problems.push(format!(
                "{place}: records {records} leaves the declared members at {token} (Annex S2 rule 10)"
            ));
            return;
        }
    }
    if current.is_some_and(|node| node["type"] == "array") {
        current = cut_node(schemas, current.and_then(|node| node.get("items")));
    }
    for path in paths.iter().chain(&keep) {
        let Some(segments) = path_segments(path) else {
            problems.push(format!("{place}: {path} is not a field path (Annex F1)"));
            continue;
        };
        let mut at = current;
        for (i, segment) in segments.iter().enumerate() {
            let Some(node) = at else {
                break;
            };
            let properties = node["properties"].as_object();
            let declared = properties.is_some_and(|properties| properties.contains_key(&segment.key));
            if segment.bracket == is_identifier(&segment.key) {
                problems.push(format!(
                    "{place}: {path} writes {} {} (Annex S2 rule 14)",
                    segment.key,
                    if segment.bracket {
                        "in brackets although it is an identifier"
                    } else {
                        "without brackets although it is not an identifier"
                    }
                ));
            }
            if !declared {
                let extra = node.get("additionalProperties");
                let map_node = extra.is_some_and(|extra| extra.is_object() || *extra == true);
                if map_node && i > 0 && properties.is_none_or(Map::is_empty) {
                    at = extra
                        .filter(|extra| extra.is_object())
                        .and_then(|extra| cut_node(schemas, Some(extra)));
                    if segment.array {
                        at = at.and_then(|node| cut_node(schemas, node.get("items")));
                    }
                    continue;
                }
                problems.push(format!(
                    "{place}: path {path} names {}, which is not declared (Annex S2 rule 10)",
                    segment.key
                ));
                break;
            }
            let member = properties.and_then(|properties| properties.get(&segment.key));
            at = cut_node(schemas, member);
            if segment.array {
                if !at.is_some_and(|node| node["type"] == "array") {
                    problems.push(format!(
                        "{place}: path {path} goes through {}[] but it is not an array (Annex F1)",
                        segment.key
                    ));
                    break;
                }
                at = at.and_then(|node| cut_node(schemas, node.get("items")));
            } else if at.is_some_and(|node| node["type"] == "array") && i + 1 < segments.len() {
                problems.push(format!(
                    "{place}: path {path} goes through the array {} without [] (Annex F1)",
                    segment.key
                ));
                break;
            }
        }
    }
}

/// Annex S2 rule 15: a member that holds its default value is absent from every document.
fn default_problems(catalog: &Catalog, out: &mut Vec<String>) {
    for entry in catalog.entries() {
        if entry["kind"] == "operation" {
            out.push(format!(
                "tree entry {}: kind operation is the default and is omitted (Annex S2 rule 15)",
                text(&entry["operation"])
            ));
        }
    }
    let mut arguments: Vec<(String, &Value)> = list(&catalog.tree["arguments"])
        .iter()
        .map(|argument| (format!("tree argument {}", text(&argument["name"])), argument))
        .collect();
    for (id, operation) in &catalog.operations {
        for argument in list(&operation["arguments"]).iter().filter(|a| a.is_object()) {
            arguments.push((format!("{id} argument {}", text(&argument["name"])), argument));
        }
        for output in list(&operation["outputs"]) {
            if output["kind"] == "report" {
                out.push(format!(
                    "{id}: output kind report is the default and is omitted (Annex S2 rule 15)"
                ));
            }
            if output["schemaVersion"] == "1.0" {
                out.push(format!(
                    "{id}: output schemaVersion 1.0 is the default and is omitted (Annex S2 rule 15)"
                ));
            }
        }
        if operation["input"]["batch"] == false {
            out.push(format!(
                "{id}: input.batch false is the default and is omitted (Annex S2 rule 15)"
            ));
        }
    }
    for (place, argument) in arguments {
        let value_type = value_type_of(argument);
        let cli = argument.get("cli").filter(|cli| cli.is_object());
        let defaults = [
            ("required", argument["required"] == false),
            ("repeatable", argument["repeatable"] == false),
            ("valueType", argument["valueType"] == "string"),
            (
                "default",
                argument.get("default").is_some_and(Value::is_null)
                    || (value_type == "boolean" && argument["default"] == false)
                    || (cli.is_some_and(|cli| is_true(&cli["count"]))
                        && argument["default"] == 0),
            ),
        ];
        for (member, at_default) in defaults {
            if at_default {
                out.push(format!(
                    "{place}: {member} holds its default and is omitted (Annex S2 rule 15)"
                ));
            }
        }
        if let Some(cli) = cli {
            for key in ["variadic", "commaList", "count"] {
                if cli[key] == false {
                    out.push(format!(
                        "{place}: cli.{key} false is the default and is omitted (Annex S2 rule 15)"
                    ));
                }
            }
        }
    }
}

/// Every rule of Annex S2 and the binding rules over the catalog a tool serves, whatever the binding it serves: one line
/// per problem, empty when the catalog is consistent. The registries and the `schemas` answers are part of it.
pub fn catalog_problems(catalog: &Catalog) -> Vec<String> {
    let mut out = Vec::new();
    default_problems(catalog, &mut out);
    let tree = &catalog.tree;
    let entries = catalog.entries();
    let ids = catalog.operation_ids();
    let entry_id = |entry: &Value| text(&entry["operation"]).into_owned();
    let group_ids: Vec<String> = entries
        .iter()
        .filter(|entry| entry["kind"] == "group")
        .map(entry_id)
        .collect();
    let tree_arguments: Vec<String> = list(&tree["arguments"])
        .iter()
        .map(|argument| text(&argument["name"]).into_owned())
        .collect();

    // the tree
    let distinct: HashSet<String> = entries.iter().map(entry_id).collect();
    if distinct.len() != entries.len() {
        out.push("an operation or group appears twice in the tree".to_string());
    }
    if !ids.contains(&"schema") {
        out.push("the tree lists no `schema` operation".to_string());
    }
    if catalog.level() == "L2" && !ids.contains(&"skills_show") {
        out.push("an L2 tree lists no `skills_show` operation".to_string());
    }
    if !has(tree, "query") && entries.is_empty() {
        out.push("the tree lists no operation".to_string());
    }
    let shape_labels = list(&tree["pathShape"]);
    for (at, entry) in entries.iter().enumerate() {
        let id = entry_id(entry);
        let words: Vec<&str> = id.split('_').collect();
        if !shape_labels.is_empty() && words.len() > shape_labels.len() {
            out.push(format!(
                "{id} has {} words, more than pathShape has labels (Annex S2 rule 16)",
                words.len()
            ));
        }
        if words[0] == "schema" && id != "schema" {
            out.push(format!(
                "{id}: the first word schema is reserved for the schema operation"
            ));
        }
        if words[0] == "skills" && id != "skills_show" && id != "skills" {
            out.push(format!(
                "{id}: the first word skills is reserved for skills_show"
            ));
        }
        let parent = words[..words.len() - 1].join("_");
        if words.len() > 1 && !group_ids.contains(&parent) {
            out.push(format!(
                "{id}: its group {parent} is not in the tree (Annex S2 rule 1)"
            ));
        }
        let below = |other: &Value| entry_id(other).starts_with(&format!("{id}_"));
        if entry["kind"] == "group" {
            let first_operation = entries
                .iter()
                .position(|other| below(other) && other["kind"] != "group");
            let after = first_operation.is_none_or(|first| at > first);
            if after && entries.iter().any(below) {
                out.push(format!("group {id} comes after one of its operations"));
            }
        }
        if entry["kind"] != "group" && !catalog.operations.contains_key(&id) {
            out.push(format!("{id} is in the tree and has no operation document"));
        }
        if entry["kind"] == "group" && !catalog.groups.contains_key(&id) {
            out.push(format!("group {id} is in the tree and has no group document"));
        }
    }
    for (id, group) in &catalog.groups {
        let depth = id.split('_').count() + 1;
        let children: Vec<Value> = entries
            .iter()
            .filter(|entry| {
                let child = entry_id(entry);
                child.starts_with(&format!("{id}_")) && child.split('_').count() == depth
            })
            .cloned()
            .collect();
        if !same(&group["operations"], &Value::Array(children)) {
            out.push(format!(
                "group {id}: its operations are not the tree entries one word below it"
            ));
        }
        if let Some(entry) = entries.iter().find(|entry| entry["operation"] == *id) {
            if entry["summary"] != group["summary"] {
                out.push(format!(
                    "group {id}: its summary differs from the tree entry"
                ));
            }
        }
    }
    for id in &ids {
        let Some(operation) = catalog.operations.get(*id) else {
            continue;
        };
        let entry = entries.iter().find(|entry| entry["operation"] == *id);
        if let Some(entry) = entry {
            if operation["summary"] != entry["summary"] || operation["effect"] != entry["effect"] {
                out.push(format!(
                    "{id}: the tree entry says another summary or effect than the operation document"
                ));
            }
        }
        if operation["operation"] != *id {
            out.push(format!(
                "{id}: the operation document names {}",
                text(&operation["operation"])
            ));
        }
    }
    for id in catalog.operations.keys() {
        if !ids.contains(&id.as_str()) {
            out.push(format!("{id} has an operation document and is not in the tree"));
        }
    }

    // the shared arguments
    for argument in list(&tree["arguments"]) {
        let place = format!("tree argument {}", text(&argument["name"]));
        argument_problems(catalog, argument, &place, &mut out);
    }
    let mut used: HashSet<String> = HashSet::new();

    // every operation
    let mut types: Vec<(String, String)> = Vec::new();
    for id in ids.iter().copied() {
        let Some(operation) = catalog.operations.get(id) else {
            continue;
        };
        let answer = catalog.schemas.get(id);
        let arguments = catalog.full_arguments(operation);
        let own = list(&operation["arguments"]);
        let names: Vec<String> = arguments
            .iter()
            .map(|argument| text(&argument["name"]).into_owned())
            .collect();
        let named = |name: &str| names.iter().any(|known| known == name);
        let distinct: HashSet<&String> = names.iter().collect();
        if distinct.len() != names.len() {
            out.push(format!(
                "{id}: an argument name is given twice (Annex S2 rule 9)"
            ));
        }
        let declares_fields = list(&operation["outputs"])
            .iter()
            .any(|output| has(output, "fields"));
        for argument in own {
            match argument {
                Value::String(name) => {
                    used.insert(name.clone());
                    let shared = tree_arguments.contains(name);
                    let reserved = reserved_argument(name).is_some();
                    if !shared && !reserved {
                        out.push(format!(
                            "{id}: argument {name} is neither a shared argument of the tree nor a reserved one (Annex S2 rule 15)"
                        ));
                    }
                    if name == "fields" && declares_fields {
                        out.push(format!(
                            "{id}: fields is implied by an output's fields and is not listed (Annex S2 rule 15)"
                        ));
                    }
                    if shared && reserved {
                        out.push(format!(
                            "{id}: {name} names a shared and a reserved argument"
                        ));
                    }
                }
                Value::Object(_) => {
                    let name = text(&argument["name"]);
                    if tree_arguments.iter().any(|shared| *shared == *name) {
                        out.push(format!(
                            "{id}: argument {name} is given in full and shared (Annex S2 rule 15)"
                        ));
                    }
                    let kind = value_type_of(argument).to_string();
                    if let Some((_, previous)) = types.iter().find(|(known, _)| *known == *name) {
                        if *previous != kind && !argument["cli"].is_object() {
                            out.push(format!(
                                "{id}: argument {name} is {kind} here and {previous} in another operation (Annex S1 item 3)"
                            ));
                        }
                    }
                    types.retain(|(known, _)| *known != *name);
                    types.push((name.into_owned(), kind));
                }
                _ => {}
            }
        }
        for argument in &arguments {
            let place = format!("{id} argument {}", text(&argument["name"]));
            argument_problems(catalog, argument, &place, &mut out);
        }
        let positions: Vec<f64> = arguments
            .iter()
            .filter_map(|argument| argument["cli"]["position"].as_f64())
            .collect();
        let mut sorted = positions.clone();
        sorted.sort_by(f64::total_cmp);
        if !positions.is_empty()
            && !sorted
                .iter()
                .enumerate()
                .all(|(at, position)| *position == at as f64)
        {
            out.push(format!(
                "{id}: operand positions are not 0, 1, 2, … (CLI binding)"
            ));
        }
        let shorts: Vec<&str> = arguments
            .iter()
            .filter_map(|argument| argument["cli"]["short"].as_str())
            .collect();
        if shorts.iter().collect::<HashSet<_>>().len() != shorts.len() {
            out.push(format!("{id}: a short letter is used twice"));
        }

        // effect, idempotency, async
        let effect = text(&operation["effect"]);
        if effect == "read" && has(operation, "idempotency") {
            out.push(format!(
                "{id}: a read operation has no idempotency (Annex S2 rule 6)"
            ));
        }
        if effect != "read" && !has(operation, "idempotency") {
            out.push(format!(
                "{id}: a {effect} operation declares idempotency (Annex S2 rule 6)"
            ));
        }
        if let Some(work) = operation.get("async") {
            let monitor = if work.is_object() {
                text(&work["monitor"]).into_owned()
            } else {
                String::new()
            };
            match catalog.operations.get(&monitor) {
                None => out.push(format!(
                    "{id}: async.monitor {monitor} is not an operation of the catalog (Annex S2 rule 6)"
                )),
                Some(target) => {
                    if target["effect"] != "read" {
                        out.push(format!(
                            "{id}: async.monitor {monitor} is not a read operation"
                        ));
                    }
                    let offered: Vec<String> = catalog
                        .full_arguments(target)
                        .iter()
                        .map(|argument| text(&argument["name"]).into_owned())
                        .collect();
                    if !offered.iter().any(|n| n == "wait") || !offered.iter().any(|n| n == "timeout")
                    {
                        out.push(format!(
                            "{id}: async.monitor {monitor} offers no wait and timeout"
                        ));
                    }
                }
            }
            if effect == "read" {
                out.push(format!("{id}: a read operation does not start work"));
            }
        }
        if effect == "destructive" && !(named("commit") && named("planDigest")) {
            out.push(format!(
                "{id}: a destructive operation takes commit and planDigest (core: preview and commit)"
            ));
        }
        if named("commit") != named("planDigest") {
            out.push(format!("{id}: commit and planDigest come together"));
        }
        if !named("limit") && named("cursor") {
            out.push(format!("{id}: cursor without limit"));
        }

        // the CLI-only members
        let input = &operation["input"];
        let binding = catalog.binding();
        if is_true(&input["batch"]) {
            if binding != "cli" {
                out.push(format!(
                    "{id}: a batch is a CLI feature; a catalog served by {binding} has none"
                ));
            }
            if !has(input, "maxItems") {
                out.push(format!("{id}: a batch declares input.maxItems"));
            }
            if effect == "destructive" {
                out.push(format!("{id}: a destructive operation takes no batch"));
            }
        } else if has(input, "maxItems") {
            out.push(format!("{id}: input.maxItems without input.batch"));
        }
        let outputs: Vec<&Value> = list(&operation["outputs"])
            .iter()
            .filter(|output| output.is_object())
            .collect();
        if outputs.iter().any(|output| is_true(&output["batch"])) != is_true(&input["batch"]) {
            out.push(format!(
                "{id}: an output has batch: true exactly when input.batch is true"
            ));
        }
        if binding != "cli" && outputs.iter().any(|output| output["kind"] == "artifact") {
            out.push(format!(
                "{id}: an artifact output is a CLI text-mode fact"
            ));
        }

        // outputs
        let refs: Vec<String> = outputs
            .iter()
            .map(|output| text(&output["schemaRef"]).into_owned())
            .collect();
        if refs.iter().collect::<HashSet<_>>().len() != refs.len() {
            out.push(format!(
                "{id}: two outputs share a schemaRef (Annex S2 rule 2)"
            ));
        }
        let plain = |output: &&Value| !has(output, "when") && !is_true(&output["batch"]);
        let unnamed: Vec<usize> = outputs
            .iter()
            .enumerate()
            .filter(|(_, output)| plain(output))
            .map(|(at, _)| at)
            .collect();
        if unnamed.len() > 1 {
            out.push(format!(
                "{id}: more than one output has neither when nor batch (Annex S2 rule 7)"
            ));
        }
        if outputs.len() > 1
            && outputs
                .iter()
                .enumerate()
                .any(|(at, output)| plain(output) && Some(&at) != unnamed.first())
        {
            out.push(format!("{id}: outputs are not told apart"));
        }

        // errors
        let errors = texts(&operation["errors"]);
        let implied = implied_codes(operation, &arguments);
        for code in &errors {
            if implied.contains(&code.as_str()) {
                out.push(format!(
                    "{id}: {code} is implied and not listed (Annex S2 rule 5)"
                ));
            }
            if catalog.error_entry(code).is_none() {
                out.push(format!("{id}: {code} is not in the error registry"));
            }
        }
        let constraints = list(&operation["constraints"]);
        for constraint in constraints.iter().filter(|c| c.is_object()) {
            let mut mentioned = texts(&constraint["names"]);
            mentioned.extend(texts(&constraint["then"]));
            if constraint["if"].is_object() {
                mentioned.push(text(&constraint["if"]["name"]).into_owned());
            }
            for name in mentioned {
                if !named(&name) {
                    out.push(format!(
                        "{id}: constraint names {name}, which is no argument (Annex S2 rule 5)"
                    ));
                }
            }
            if has(constraint, "code") {
                let code = text(&constraint["code"]);
                if !errors.iter().any(|known| *known == *code) && !implied.contains(&&*code) {
                    out.push(format!("{id}: constraint code {code} is not in errors"));
                }
            }
            if let Value::Array(values) = &constraint["if"]["in"] {
                let target = arguments
                    .iter()
                    .find(|argument| argument["name"] == constraint["if"]["name"]);
                match target {
                    Some(target) if value_type_of(target) == "boolean" => out.push(format!(
                        "{id}: a constraint's in is never on a boolean argument"
                    )),
                    Some(target) => {
                        for value in values {
                            if let Some(why) = element_rejection(target, value) {
                                out.push(format!(
                                    "{id}: in value {value} is not a value of {} ({why})",
                                    text(&target["name"])
                                ));
                            }
                        }
                    }
                    None => {}
                }
            }
        }
        let twice = constraints
            .iter()
            .enumerate()
            .any(|(at, relation)| constraints[..at].iter().any(|earlier| same(earlier, relation)));
        if twice {
            out.push(format!(
                "{id}: a relation is stated twice (Annex S2 rule 5)"
            ));
        }
        for validator in list(&operation["validators"]) {
            for name in texts(&validator["arguments"]) {
                if !named(&name) {
                    out.push(format!(
                        "{id}: validator names {name}, which is no argument (Annex S2 rule 12)"
                    ));
                }
            }
            let code = text(&validator["code"]);
            if !errors.iter().any(|known| *known == *code) && !implied.contains(&&*code) {
                out.push(format!(
                    "{id}: validator code {code} is not in errors (Annex S2 rule 12)"
                ));
            }
            if catalog
                .error_entry(&code)
                .is_some_and(|entry| entry["refused"] != true)
            {
                out.push(format!(
                    "{id}: validator code {code} is not a refusal (Annex S2 rule 12)"
                ));
            }
        }

        // examples
        for (at, example) in list(&operation["examples"]).iter().enumerate() {
            if !example.is_object() {
                continue;
            }
            if let Some(why) = input_problems(catalog, operation, example, &[]).first() {
                out.push(format!("{id}: example {at}: {why} (Annex S2 rule 11)"));
            }
        }

        // the schemas answer
        let Some(answer) = answer else {
            out.push(format!("{id}: no schemas answer"));
            continue;
        };
        schemas_problems(catalog, id, operation, answer, &arguments, &mut out);
        let empty = Map::new();
        let schemas = answer["schemas"].as_object().unwrap_or(&empty);
        for output in outputs.iter().filter(|output| output["fields"].is_object()) {
            fields_problems(output, schemas, &format!("{id} fields"), &mut out);
        }
    }
    for name in &tree_arguments {
        if !used.contains(name) {
            out.push(format!(
                "tree argument {name} is named by no operation (Annex S2 rule 15)"
            ));
        }
    }
    registry_problems(catalog, &mut out);
    out
}

/// The `schemas` answer of an operation (Annex S2 rules 2, 3, 11, 12): `Input` is the derived one, every ref resolves and
/// is reached, every named schema compiles, `rejects` match the validators.
fn schemas_problems(
    catalog: &Catalog,
    id: &str,
    operation: &Value,
    answer: &Value,
    arguments: &[Value],
    out: &mut Vec<String>,
) {
    let place = format!("{id} schemas");
    let empty = Map::new();
    let schemas = answer["schemas"].as_object().unwrap_or(&empty);
    if answer["operation"] != *id {
        out.push(format!(
            "{place}: the answer names {}",
            text(&answer["operation"])
        ));
    }
    let derived = derive_input(arguments);
    match schemas.get("Input") {
        None => out.push(format!("{place}: no Input (Annex S2 rule 3)")),
        Some(input) if !same(input, &derived) => out.push(format!(
            "{place}: Input differs from the schema derived from the arguments (Annex S2 rule 3)"
        )),
        Some(_) => {}
    }
    let roots = output_refs(operation);
    for root in &roots {
        if !schemas.contains_key(root) {
            out.push(format!(
                "{place}: a ref names {root}, which the answer does not hold (Annex S2 rule 2)"
            ));
        }
    }
    let reached = reach(schemas, &roots);
    for name in schemas.keys() {
        if name != "Input" && !reached.contains(name) {
            out.push(format!(
                "{place}: {name} is reached by no ref (Annex S2 rule 2)"
            ));
        }
    }
    if roots.iter().any(|root| root == "Input") {
        out.push(format!("{place}: no ref takes the name Input"));
    }
    for name in schemas.keys().filter(|name| *name != "Input") {
        if let Err(error) = user_validator(schemas, name) {
            out.push(format!(
                "{place}: {name} does not compile: {error} (Annex S2 rule 2)"
            ));
        }
    }
    let validators = list(&operation["validators"]);
    let rejects = list(&answer["rejects"]);
    if validators.len() != rejects.len() {
        out.push(format!(
            "{place}: rejects holds {} lists for {} validators (Annex S2 rule 12)",
            rejects.len(),
            validators.len()
        ));
    }
    let examples = list(&operation["examples"]);
    for (at, documents) in rejects.iter().enumerate() {
        for document in list(documents).iter().filter(|d| d.is_object()) {
            if let Some(why) = input_problems(catalog, operation, document, &[]).first() {
                out.push(format!(
                    "{place}: rejects {at} holds a document that is not complete: {why} (Annex S2 rule 12)"
                ));
            }
            if examples.iter().any(|example| same(example, document)) {
                out.push(format!(
                    "{place}: a rejects document is also an example (Annex S2 rule 12)"
                ));
            }
        }
    }
}

/// Annex S2 rule 13 and the presence of the core codes: the error and warning registries (core 6.2, 6.4, 6.5).
fn registry_problems(catalog: &Catalog, out: &mut Vec<String>) {
    let mut seen: HashSet<String> = HashSet::new();
    for entry in &catalog.errors {
        let code = text(&entry["code"]).into_owned();
        if !seen.insert(code.clone()) {
            out.push(format!("registry: {code} appears twice (Annex S2 rule 13)"));
        }
        if RETIRED_CODES.contains(&code.as_str()) {
            out.push(format!(
                "registry: {code} is a code name of atip/1 and no atip/2 code (core: errors)"
            ));
        }
        if let Some(problem) = registration_problem(
            &code,
            entry["refused"] == true,
            entry["retryable"] == true,
        ) {
            out.push(format!("registry: {problem} (Annex S2 rule 13)"));
        }
        let reasons: Vec<String> = list(&entry["reasons"])
            .iter()
            .map(|reason| {
                if reason.is_object() {
                    text(&reason["reason"]).into_owned()
                } else {
                    String::new()
                }
            })
            .collect();
        if reasons.iter().collect::<HashSet<_>>().len() != reasons.len() {
            out.push(format!(
                "registry: a reason appears twice under {code} (Annex S2 rule 13)"
            ));
        }
    }
    for code in required_codes(catalog) {
        if !seen.contains(&code) {
            out.push(format!("registry: the core code {code} is not registered"));
        }
    }
    let warnings: Vec<String> = catalog
        .warnings
        .iter()
        .map(|warning| text(&warning["code"]).into_owned())
        .collect();
    if warnings.iter().collect::<HashSet<_>>().len() != warnings.len() {
        out.push("warnings: a code appears twice (Annex S2 rule 13)".to_string());
    }
}
