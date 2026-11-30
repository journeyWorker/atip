//! The input document a CLI argv gives (CLI binding 4): the words of the id, flags by their kebab-case names, `-x` shorts,
//! operands by `cli.position`, comma lists, repeated flags and `--input` (merged; a conflict is `INPUT_CONFLICT`).

use serde_json::{Map, Number, Value};

use super::json::{camel, is_true, list, same, text};
use crate::catalog::{is_repeatable, value_type_of, Catalog};

/// What an argv says: the operation its words name, the input document the tool receives, and what is wrong with it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedArgv {
    /// The operation the leading words name, when the catalog has it.
    pub operation: Option<String>,
    /// The id the caller wrote, resolved or not: the leading words, and the next word that is no flag when they name no
    /// operation (`""` for none).
    pub attempted: String,
    /// The input document: the flags, shorts and operands, merged with an `--input` object.
    pub arguments: Map<String, Value>,
    /// The documents of an `--input` array (a batch), instead of `arguments`.
    pub batch: Option<Vec<Value>>,
    /// Surplus operands, a value that is no JSON, and `INPUT_CONFLICT:` lines for an argument given twice with
    /// different values.
    pub problems: Vec<String>,
}

/// `Number(text)` of JavaScript for the texts an argument takes: the number it reads, else the text itself.
fn number_or_text(word: &str) -> Value {
    let trimmed = word.trim();
    let parsed = if trimmed.is_empty() {
        Some(0.0)
    } else {
        trimmed
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
    };
    match parsed {
        Some(number) => {
            if number.fract() == 0.0 && number.abs() < 9.0e15 {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "an integral value below 9e15 fits an i64"
                )]
                let whole = number as i64;
                Value::from(whole)
            } else {
                Number::from_f64(number)
                    .map_or_else(|| Value::String(word.to_string()), Value::Number)
            }
        }
        None => Value::String(word.to_string()),
    }
}

struct Reading<'a> {
    document: Map<String, Value>,
    problems: Vec<String>,
    arguments: &'a [Value],
}

impl Reading<'_> {
    fn one(&mut self, value_type: &str, word: &str) -> Value {
        match value_type {
            "integer" | "number" => number_or_text(word),
            "json" => serde_json::from_str(word).unwrap_or_else(|error| {
                self.problems.push(format!("{word} is not JSON: {error}"));
                Value::String(word.to_string())
            }),
            _ => Value::String(word.to_string()),
        }
    }

    /// Records a flag, short or operand for `argument`; `word` is `None` for a flag that takes no value.
    fn put(&mut self, argument: &Value, word: Option<&str>) {
        let name = text(&argument["name"]).into_owned();
        let value_type = value_type_of(argument).to_string();
        let cli = &argument["cli"];
        if value_type == "boolean" {
            self.document.insert(name, Value::Bool(true));
        } else if is_true(&cli["count"]) {
            let count = self
                .document
                .get(&name)
                .and_then(Value::as_f64)
                .unwrap_or(0.0)
                + 1.0;
            #[expect(
                clippy::cast_possible_truncation,
                reason = "a count of repeated flags is small"
            )]
            let count = count as i64;
            self.document.insert(name, Value::from(count));
        } else if let Some(word) = word {
            let values: Vec<Value> = if is_true(&cli["commaList"]) {
                word.split(',')
                    .map(|part| self.one(&value_type, part))
                    .collect()
            } else {
                vec![self.one(&value_type, word)]
            };
            if is_repeatable(argument) {
                let mut all = list(self.document.get(&name).unwrap_or(&Value::Null)).to_vec();
                all.extend(values);
                self.document.insert(name, Value::Array(all));
            } else if let Some(first) = values.into_iter().next() {
                self.document.insert(name, first);
            }
        }
    }

    fn flag_takes_no_value(argument: &Value) -> bool {
        value_type_of(argument) == "boolean" || is_true(&argument["cli"]["count"])
    }

    fn find(&self, name: &str) -> Option<&Value> {
        self.arguments
            .iter()
            .find(|argument| argument["name"] == name)
    }
}

/// The input document `argv` (the words after the tool name) gives with `catalog` (CLI binding 4): the leading words that
/// name an operation or group, flags by their kebab-case names (`--for-agent`), `-x` shorts, operands by `cli.position`
/// (the last variadic takes the rest), comma lists, repeated flags, `--` before operands, `--input` (a document merged in,
/// or an array: a batch). A flag the operation does not know is kept under its name, so that the tool's refusal can point
/// at it.
pub fn parse_argv(catalog: &Catalog, argv: &[String]) -> ParsedArgv {
    let ids: Vec<&String> = catalog
        .operations
        .keys()
        .chain(catalog.groups.keys())
        .collect();
    let mut words: Vec<&str> = Vec::new();
    let mut at = 0;
    while at < argv.len() && !argv[at].starts_with('-') {
        let joined = [words.as_slice(), &[argv[at].as_str()]].concat().join("_");
        let prefix = format!("{joined}_");
        if ids
            .iter()
            .any(|id| **id == joined || id.starts_with(&prefix))
        {
            words.push(&argv[at]);
            at += 1;
        } else {
            break;
        }
    }
    let id = words.join("_");
    let operation = catalog.operations.get(&id);
    let attempted = match argv.get(at) {
        Some(next) if operation.is_none() && !next.starts_with('-') => {
            [words.as_slice(), &[next.as_str()]].concat().join("_")
        }
        _ => id.clone(),
    };
    let mut result = ParsedArgv {
        operation: operation.map(|_| id.clone()),
        attempted,
        ..ParsedArgv::default()
    };
    let arguments = operation.map_or_else(Vec::new, |op| catalog.full_arguments(op));
    let mut reading = Reading {
        document: Map::new(),
        problems: Vec::new(),
        arguments: &arguments,
    };
    let mut operands: Vec<&Value> = arguments
        .iter()
        .filter(|argument| argument["cli"]["position"].is_number())
        .collect();
    operands.sort_by(|a, b| {
        let position = |argument: &Value| argument["cli"]["position"].as_f64().unwrap_or(0.0);
        position(a).total_cmp(&position(b))
    });
    let mut input: Option<Value> = None;
    let mut operand_words: Vec<&str> = Vec::new();
    while at < argv.len() {
        let word = argv[at].as_str();
        at += 1;
        if word == "--json" {
            continue;
        }
        if word == "--" {
            operand_words.extend(argv[at..].iter().map(String::as_str));
            break;
        }
        if let Some((flag, value)) = long_flag(word) {
            let name = camel(flag);
            if name == "input" {
                let raw = value.or_else(|| {
                    at += 1;
                    argv.get(at - 1).map(String::as_str)
                });
                match raw.map(serde_json::from_str::<Value>) {
                    Some(Ok(parsed)) => input = Some(parsed),
                    Some(Err(error)) => reading
                        .problems
                        .push(format!("--input is not JSON: {error}")),
                    None => reading.problems.push("--input has no value".to_string()),
                }
                continue;
            }
            let Some(argument) = reading.find(&name).cloned() else {
                reading.document.insert(
                    name,
                    value.map_or(Value::Bool(true), |v| Value::String(v.to_string())),
                );
                continue;
            };
            if Reading::flag_takes_no_value(&argument) {
                reading.put(&argument, None);
            } else {
                let word = value.or_else(|| {
                    at += 1;
                    argv.get(at - 1).map(String::as_str)
                });
                reading.put(&argument, word);
            }
            if name == "fields" {
                if let Some(value) = value {
                    let split = value.split(',').map(|part| Value::String(part.to_string()));
                    reading
                        .document
                        .insert("fields".to_string(), Value::Array(split.collect()));
                }
            }
        } else if let Some(letters) = word.strip_prefix('-').filter(|letters| {
            !letters.is_empty() && letters.chars().all(|c| c.is_ascii_alphabetic())
        }) {
            let chars: Vec<char> = letters.chars().collect();
            for (n, letter) in chars.iter().enumerate() {
                let found = reading
                    .arguments
                    .iter()
                    .find(|argument| argument["cli"]["short"].as_str() == Some(&letter.to_string()))
                    .cloned();
                let Some(argument) = found else {
                    reading
                        .document
                        .insert(letter.to_string(), Value::Bool(true));
                    continue;
                };
                if Reading::flag_takes_no_value(&argument) {
                    reading.put(&argument, None);
                } else if n == chars.len() - 1 {
                    at += 1;
                    let next = argv.get(at - 1).map(String::as_str);
                    reading.put(&argument, next);
                } else {
                    let rest: String = chars[n + 1..].iter().collect();
                    reading.put(&argument, Some(&rest));
                }
            }
        } else {
            operand_words.push(word);
        }
    }
    let mut rest = operand_words.into_iter();
    for argument in operands {
        let Some(first) = rest.next() else {
            break;
        };
        if is_true(&argument["cli"]["variadic"]) {
            reading.put(argument, Some(first));
            for word in rest.by_ref() {
                reading.put(argument, Some(word));
            }
        } else {
            reading.put(argument, Some(first));
        }
    }
    let surplus: Vec<&str> = rest.collect();
    if !surplus.is_empty() && operation.is_some() {
        reading
            .problems
            .push(format!("unexpected operands {}", surplus.join(" ")));
    }
    let Reading {
        document,
        mut problems,
        ..
    } = reading;
    match input {
        Some(Value::Array(items)) => {
            result.batch = Some(items);
            result.arguments = Map::new();
        }
        Some(Value::Object(given)) => {
            let mut merged = document.clone();
            for (name, value) in given {
                if document
                    .get(&name)
                    .is_some_and(|earlier| !same(earlier, &value))
                {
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

/// `--name` or `--name=value`: the flag's kebab-case name and its value.
fn long_flag(word: &str) -> Option<(&str, Option<&str>)> {
    let rest = word.strip_prefix("--")?;
    let (name, value) = match rest.split_once('=') {
        Some((name, value)) => (name, Some(value)),
        None => (rest, None),
    };
    let mut chars = name.chars();
    let valid = chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    valid.then_some((name, value))
}
