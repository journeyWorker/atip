//! The CLI binding seen from the checker: the argv a step renders to (CLI binding Table T9) and the input document an argv gives
//! (CLI binding 2.2, 7.3).

use serde_json::{Map, Value};

use super::json::{camel, list, same, text};
use crate::catalog::{is_repeatable, value_type_of, Catalog};
use crate::step::CONTROL_ARGUMENTS;

/// `forAgent` as `for-agent`.
fn kebab(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 2);
    for c in name.chars() {
        if c.is_ascii_uppercase() {
            out.push('-');
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// `String(value)` of a flag value: an array joined by commas.
fn flag_text(value: &Value) -> String {
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| text(item).into_owned())
            .collect::<Vec<_>>()
            .join(","),
        other => text(other).into_owned(),
    }
}

/// T9 (CLI binding 7.4): the argv of a step in its two forms: `id` and `parent` as operand and flag, or left in
/// `--input`.
pub fn render_cli_forms(catalog: &Catalog, step: &Value) -> [Vec<String>; 2] {
    let empty = Map::new();
    let arguments = step["arguments"].as_object().unwrap_or(&empty);
    let id = text(&step["operation"]);
    let item = catalog
        .operations
        .get(id.as_ref())
        .is_some_and(|operation| catalog.is_item_operation(operation));
    let mut controls: Vec<String> = Vec::new();
    for name in CONTROL_ARGUMENTS {
        match arguments.get(name) {
            None | Some(Value::Bool(false)) => {}
            Some(Value::Bool(true)) => controls.push(format!("--{}", kebab(name))),
            Some(value) => controls.push(format!("--{}={}", kebab(name), flag_text(value))),
        }
    }
    let form = |inline: bool| -> Vec<String> {
        let mut argv: Vec<String> = id.split('.').map(str::to_string).collect();
        let mut emitted: Vec<&str> = Vec::new();
        if inline {
            if let (true, Some(value)) = (item, arguments.get("id")) {
                argv.push(text(value).into_owned());
                emitted.push("id");
            }
            if let Some(value) = arguments.get("parent") {
                argv.push(format!("--parent={}", text(value)));
                emitted.push("parent");
            }
        }
        argv.extend(controls.iter().cloned());
        let rest: Map<String, Value> = arguments
            .iter()
            .filter(|(name, _)| {
                !CONTROL_ARGUMENTS.contains(&name.as_str()) && !emitted.contains(&name.as_str())
            })
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        if !rest.is_empty() {
            argv.push(format!("--input={}", Value::Object(rest)));
        }
        argv.push("--json".to_string());
        argv
    };
    [form(true), form(false)]
}

/// What an argv gives: the operation it names (when it names one), the words the caller wrote (`attempted`, `""` for none),
/// the input document or the batch, and what does not parse.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedArgv {
    pub operation: Option<String>,
    pub attempted: String,
    pub arguments: Map<String, Value>,
    pub batch: Option<Vec<Value>>,
    pub problems: Vec<String>,
}

/// `Number(text)` as JavaScript reads it, as a JSON number; `None` for `NaN`.
fn js_number(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let number: f64 = if trimmed.is_empty() {
        0.0
    } else {
        trimmed.parse().ok()?
    };
    if !number.is_finite() {
        return None;
    }
    if number.fract() == 0.0 && number.abs() < 9_007_199_254_740_992.0 {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "an integral value within ±2^53 converts exactly"
        )]
        return Some(Value::from(number as i64));
    }
    serde_json::Number::from_f64(number).map(Value::Number)
}

/// The input document a CLI argv gives (CLI binding 2.2): the words of the id, flags by their kebab-case names, `-x`
/// shorts, operands by `cli.position`, comma lists, repeated flags, `--input` (merged; a conflict is `INPUT_CONFLICT`).
/// A flag the operation does not know is kept under its name, so that the tool's refusal can point at it.
#[expect(
    clippy::too_many_lines,
    reason = "one pass over argv, as check.ts reads it"
)]
pub fn parse_argv(catalog: &Catalog, argv: &[String]) -> ParsedArgv {
    let word = |at: usize| argv.get(at).filter(|word| !word.starts_with('-'));
    let mut index = 0;
    let mut id = String::new();
    let mut attempted = String::new();
    if let Some(first) = word(0) {
        index = 1;
        if catalog.collections.contains_key(first) {
            if let Some(second) = word(1) {
                index = 2;
                attempted = format!("{first}.{second}");
                id.clone_from(&attempted);
            } else {
                attempted.clone_from(first);
            }
        } else {
            attempted.clone_from(first);
            id.clone_from(first);
        }
    }
    let operation = catalog.operations.get(&id);
    let mut result = ParsedArgv {
        attempted,
        ..ParsedArgv::default()
    };
    if operation.is_some() {
        result.operation = Some(id.clone());
    }
    let arguments = operation.map_or_else(Default::default, |operation| {
        catalog.full_arguments(operation)
    });
    let by_name = |name: &str| arguments.iter().find(|argument| argument["name"] == name);
    let by_short = |short: char| {
        arguments.iter().find(|argument| {
            argument["cli"]["short"]
                .as_str()
                .is_some_and(|held| held.chars().eq([short]))
        })
    };
    let mut operands: Vec<&Value> = arguments
        .iter()
        .filter(|argument| argument["cli"]["position"].is_number())
        .collect();
    operands.sort_by(|a, b| {
        a["cli"]["position"]
            .as_f64()
            .unwrap_or_default()
            .total_cmp(&b["cli"]["position"].as_f64().unwrap_or_default())
    });
    let mut document = Map::new();
    let mut input: Option<Value> = None;
    let mut operand_words: Vec<String> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    let put = |document: &mut Map<String, Value>,
               argument: &Value,
               raw: Option<&str>,
               problems: &mut Vec<String>| {
        let name = text(&argument["name"]).into_owned();
        let value_type = value_type_of(argument);
        let one = |raw: &str, problems: &mut Vec<String>| -> Value {
            match value_type {
                "integer" | "number" => js_number(raw).unwrap_or_else(|| Value::from(raw)),
                "json" => serde_json::from_str(raw).unwrap_or_else(|error| {
                    problems.push(format!("--{} is not JSON: {error}", kebab(&name)));
                    Value::from(raw)
                }),
                _ => Value::from(raw),
            }
        };
        if value_type == "boolean" {
            document.insert(name, Value::Bool(true));
        } else if argument["cli"]["count"] == true {
            let count = document.get(&name).and_then(Value::as_u64).unwrap_or(0);
            document.insert(name, Value::from(count + 1));
        } else if let Some(raw) = raw {
            let values: Vec<Value> = if argument["cli"]["commaList"] == true {
                raw.split(',').map(|part| one(part, problems)).collect()
            } else {
                vec![one(raw, problems)]
            };
            if is_repeatable(argument) {
                let mut held: Vec<Value> = document
                    .get(&name)
                    .map_or_else(Default::default, |value| list(value).to_vec());
                held.extend(values);
                document.insert(name, Value::Array(held));
            } else if let Some(first) = values.into_iter().next() {
                document.insert(name, first);
            }
        }
    };
    while index < argv.len() {
        let current = &argv[index];
        if current == "--json" {
            index += 1;
            continue;
        }
        if current == "--" {
            operand_words.extend(argv[index + 1..].iter().cloned());
            break;
        }
        if let Some(rest) = current
            .strip_prefix("--")
            .filter(|rest| rest.starts_with(|c: char| c.is_ascii_lowercase()))
        {
            let (flag, value) = match rest.split_once('=') {
                Some((flag, value)) => (flag, Some(value.to_string())),
                None => (rest, None),
            };
            if flag
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            {
                let name = camel(flag);
                if name == "input" {
                    let raw = value.or_else(|| {
                        index += 1;
                        argv.get(index).cloned()
                    });
                    match raw.as_deref().map(serde_json::from_str::<Value>) {
                        Some(Ok(parsed)) => input = Some(parsed),
                        Some(Err(error)) => problems.push(format!("--input is not JSON: {error}")),
                        None => problems.push("--input has no value".to_string()),
                    }
                    index += 1;
                    continue;
                }
                let Some(argument) = by_name(&name) else {
                    document.insert(name, value.map_or(Value::Bool(true), Value::from));
                    index += 1;
                    continue;
                };
                if value_type_of(argument) == "boolean" || argument["cli"]["count"] == true {
                    put(&mut document, argument, None, &mut problems);
                } else {
                    let raw = value.clone().or_else(|| {
                        index += 1;
                        argv.get(index).cloned()
                    });
                    put(&mut document, argument, raw.as_deref(), &mut problems);
                }
                if let (true, Some(value)) = (name == "fields", &value) {
                    document.insert(
                        "fields".into(),
                        Value::Array(value.split(',').map(Value::from).collect()),
                    );
                }
                index += 1;
                continue;
            }
        }
        let short = current.strip_prefix('-').filter(|letters| {
            !letters.is_empty() && letters.bytes().all(|b| b.is_ascii_alphabetic())
        });
        if let Some(letters) = short {
            let chars: Vec<char> = letters.chars().collect();
            for (at, letter) in chars.iter().enumerate() {
                let Some(argument) = by_short(*letter) else {
                    document.insert(letter.to_string(), Value::Bool(true));
                    continue;
                };
                if value_type_of(argument) == "boolean" || argument["cli"]["count"] == true {
                    put(&mut document, argument, None, &mut problems);
                } else {
                    let raw: Option<String> = if at == chars.len() - 1 {
                        index += 1;
                        argv.get(index).cloned()
                    } else {
                        Some(chars[at + 1..].iter().collect())
                    };
                    put(&mut document, argument, raw.as_deref(), &mut problems);
                    break;
                }
            }
            index += 1;
            continue;
        }
        operand_words.push(current.clone());
        index += 1;
    }
    let mut rest = operand_words.into_iter();
    let mut left: Vec<String> = Vec::new();
    for argument in operands {
        if argument["cli"]["variadic"] == true {
            for word in rest.by_ref() {
                put(&mut document, argument, Some(&word), &mut problems);
            }
        } else if let Some(word) = rest.next() {
            put(&mut document, argument, Some(&word), &mut problems);
        } else {
            break;
        }
    }
    left.extend(rest);
    if !left.is_empty() && operation.is_some() {
        problems.push(format!("unexpected operands {}", left.join(" ")));
    }
    match input {
        Some(Value::Array(batch)) => {
            // The documents of a batch are the input; the argv's own arguments are no document of it.
            result.batch = Some(batch);
        }
        Some(Value::Object(given)) => {
            let mut merged = document.clone();
            for (name, value) in given {
                if document.get(&name).is_some_and(|held| !same(held, &value)) {
                    problems.push(format!(
                        "INPUT_CONFLICT: {name} is given twice with different values"
                    ));
                }
                merged.insert(name, value);
            }
            result.arguments = merged;
        }
        _ => result.arguments = document,
    }
    result.problems = problems;
    result
}

#[cfg(test)]
mod tests {
    use super::{js_number, kebab};
    use serde_json::json;

    #[test]
    fn a_number_reads_as_javascript_reads_it() {
        assert_eq!(js_number("7"), Some(json!(7)));
        assert_eq!(js_number(" 2.5 "), Some(json!(2.5)));
        assert_eq!(js_number(""), Some(json!(0)));
        assert_eq!(js_number("seven"), None);
        assert_eq!(kebab("planDigest"), "plan-digest");
    }
}
