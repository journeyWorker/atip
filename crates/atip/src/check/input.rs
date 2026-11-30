//! Input documents (core 4.2): the `Input` schema an operation's arguments derive, the stateless relations
//! (`constraints`, the reserved pair `commit` and `planDigest`), and the framing documents of the CLI's `--input`.

use serde_json::Value;

use super::json::{given, has, list, same, text, texts};
use super::validator::{contract_rejection, rejection};
use crate::catalog::{derive_input, Catalog};
use crate::schema::Shape;

/// The stateless relations of an operation over one input document (core 4.4): its `constraints`, and `commit` and
/// `planDigest` together. `arguments` is the operation's full argument set.
fn constraint_problems(operation: &Value, arguments: &[Value], document: &Value) -> Vec<String> {
    let mut out = Vec::new();
    for constraint in list(&operation["constraints"])
        .iter()
        .filter(|c| c.is_object())
    {
        let names = texts(&constraint["names"]);
        let n = names
            .iter()
            .filter(|name| given(arguments, document, name))
            .count();
        match constraint["rule"].as_str() {
            Some("atLeastOne") if n < 1 => {
                out.push(format!(
                    "none of {} is given (atLeastOne)",
                    names.join(", ")
                ));
            }
            Some("exactlyOne") if n != 1 => out.push(format!(
                "{n} of {} are given (exactlyOne)",
                names.join(", ")
            )),
            Some("atMostOne") if n > 1 => {
                out.push(format!("{n} of {} are given (atMostOne)", names.join(", ")));
            }
            Some(rule @ ("requires" | "forbids")) if constraint["if"].is_object() => {
                let condition = &constraint["if"];
                let name = text(&condition["name"]);
                let holds = condition_holds(arguments, condition, document);
                if holds {
                    if rule == "requires" {
                        for target in texts(&constraint["require"]) {
                            if !given(arguments, document, &target) {
                                out.push(format!("{name} requires {target}"));
                            }
                        }
                    } else {
                        for target in texts(&constraint["forbid"]) {
                            if given(arguments, document, &target) {
                                out.push(format!("{name} forbids {target}"));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let has_argument = |name: &str| {
        arguments
            .iter()
            .any(|argument| argument["name"].as_str() == Some(name))
    };
    if has_argument("commit")
        && has_argument("planDigest")
        && given(arguments, document, "commit") != given(arguments, document, "planDigest")
    {
        out.push("commit and planDigest require each other".to_string());
    }
    out
}

/// Whether the `if` of a `requires` or `forbids` constraint holds: its argument is given and, with `in`, has one of
/// those values (an array value when any item does).
fn condition_holds(arguments: &[Value], condition: &Value, document: &Value) -> bool {
    let name = text(&condition["name"]);
    given(arguments, document, &name)
        && (!has(condition, "in") || {
            let value = &document[&*name];
            let candidates: &[Value] = match value {
                Value::Array(items) => items,
                single => std::slice::from_ref(single),
            };
            candidates
                .iter()
                .any(|v| list(&condition["in"]).iter().any(|w| same(v, w)))
        })
}

/// The arguments a caller can add to `document` to satisfy a constraint of `operation` that it breaks and that refuses
/// with `error`'s code (core 12.5.3): every name of an `atLeastOne` or `exactlyOne` none of whose names is given, and
/// each missing `require` of a `requires` whose `if` holds. A constraint without `code` refuses with `INPUT_INVALID`,
/// reason `CONSTRAINT`, and so does the pairing of `commit` and `planDigest` when `arguments` (the full argument set)
/// holds both (core 7.5.3): the one of the two the document lacks.
pub(crate) fn addable_arguments(
    operation: &Value,
    arguments: &[Value],
    document: &Value,
    error: &Value,
) -> Vec<String> {
    let code = text(&error["code"]);
    let unnamed = code == "INPUT_INVALID" && error["reason"] == "CONSTRAINT";
    let mut out = Vec::new();
    let declares = |name: &str| {
        arguments
            .iter()
            .any(|declared| declared["name"].as_str() == Some(name))
    };
    if unnamed && declares("commit") && declares("planDigest") {
        match (
            given(arguments, document, "commit"),
            given(arguments, document, "planDigest"),
        ) {
            (true, false) => out.push("planDigest".to_string()),
            (false, true) => out.push("commit".to_string()),
            _ => {}
        }
    }
    for constraint in list(&operation["constraints"])
        .iter()
        .filter(|c| c.is_object())
    {
        let refuses = match constraint["code"].as_str() {
            Some(own) => own == code,
            None => unnamed,
        };
        if !refuses {
            continue;
        }
        let names = texts(&constraint["names"]);
        let none_given = !names.iter().any(|name| given(arguments, document, name));
        match constraint["rule"].as_str() {
            Some("atLeastOne" | "exactlyOne") if none_given => out.extend(names),
            Some("requires") if condition_holds(arguments, &constraint["if"], document) => out
                .extend(
                    texts(&constraint["require"])
                        .into_iter()
                        .filter(|target| !given(arguments, document, target)),
                ),
            _ => {}
        }
    }
    out
}

/// Why `document` is not a complete input document of `operation` (core 4.2, 4.4): its derived `Input`, the requirements
/// and the constraints. `missing` names the required arguments a hint leaves to the caller (core 11.2): they are not
/// required and the constraints are not judged.
pub fn input_problems(
    catalog: &Catalog,
    operation: &Value,
    document: &Value,
    missing: &[String],
) -> Vec<String> {
    let arguments = catalog.full_arguments(operation);
    let mut input = derive_input(&arguments);
    if !missing.is_empty() {
        let required: Vec<Value> = list(&input["required"])
            .iter()
            .filter(|name| !missing.iter().any(|m| name.as_str() == Some(m)))
            .cloned()
            .collect();
        if let Some(members) = input.as_object_mut() {
            if required.is_empty() {
                members.remove("required");
            } else {
                members.insert("required".to_string(), Value::Array(required));
            }
        }
    }
    if let Some(why) = rejection(&input, document) {
        return vec![format!("{why} (Input)")];
    }
    if missing.is_empty() {
        constraint_problems(operation, &arguments, document)
    } else {
        Vec::new()
    }
}

/// Why `document` is not a value of the CLI's `--input` for `operation` (CLI binding 4.3): the shape
/// `cli-input.schema.json` gives (an object, or a batch: an array of objects), a batch only where `input.batch` is `true`
/// and within `input.maxItems`, and each item a complete input document (the control arguments are flags: the document's
/// own members must still be a complete input once the caller adds them).
pub fn cli_input_problems(catalog: &Catalog, operation: &Value, document: &Value) -> Vec<String> {
    if let Some(why) = contract_rejection(Shape::CliInput, document) {
        return vec![format!("cli-input: {why}")];
    }
    let input = &operation["input"];
    let id = text(&operation["operation"]);
    if let Value::Array(items) = document {
        if !super::json::is_true(&input["batch"]) {
            return vec![format!("{id} accepts no batch")];
        }
        if input["maxItems"]
            .as_f64()
            .is_some_and(|max| items.len() as f64 > max)
        {
            return vec!["a batch has more items than input.maxItems".to_string()];
        }
    }
    let items: &[Value] = match document {
        Value::Array(items) => items,
        single => std::slice::from_ref(single),
    };
    items
        .iter()
        .enumerate()
        .flat_map(|(i, item)| {
            input_problems(catalog, operation, item, &[])
                .into_iter()
                .map(move |why| format!("item {i}: {why}"))
        })
        .collect()
}
