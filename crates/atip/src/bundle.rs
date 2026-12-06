//! The contract's own schemas inside a derived OpenAPI document (ATIP-0052 1.1 item 5, ATIP-0004 2.5.1).
//!
//! The operations `schema` and `skills.get` answer with schemas of the contract: `$ref`s to a published `$id`
//! (`https://atip.chorok.dev/2/catalog.schema.json#/$defs/data`). A generic OpenAPI tool cannot resolve those, and could
//! not type them if it did: the hosted schemas are the contract a validator uses, written in the whole of JSON Schema
//! 2020-12 (`patternProperties`, `not`, `propertyNames`, `type` arrays, conditional branches of `allOf`). So the derived
//! document carries a copy of what it names: each schema of the contract it reaches becomes the component
//! `atip.<file>.<def>` (`atip.<file>` for a whole file), with the typed profile of ATIP-0052 1.1 item 5 applied.
//! The hosted schemas themselves are not touched, and a tool's own schemas are copied as they are.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use serde_json::{json, Map, Value};

use crate::catalog::{
    walk_schemas, walk_schemas_mut, LIST_KEYWORDS, MAP_KEYWORDS, SCHEMA_KEYWORDS,
};
use crate::schema::{Shape, ID_BASE};

/// Where the components of a derived document are referred to from.
const COMPONENTS: &str = "#/components/schemas/";

/// The keywords that say what shape a branch of an `allOf` has: a branch with none of them only constrains.
const SHAPE_KEYWORDS: [&str; 7] = [
    "properties",
    "$ref",
    "type",
    "items",
    "enum",
    "const",
    "additionalProperties",
];

/// The contract's schemas, parsed once.
static CONTRACT: LazyLock<HashMap<Shape, Value>> = LazyLock::new(|| {
    Shape::ALL
        .into_iter()
        .map(|shape| {
            let schema =
                serde_json::from_str(shape.text()).expect("an embedded contract schema is JSON");
            (shape, schema)
        })
        .collect()
});

/// A schema of the contract: a whole file of `schema/`, or one entry of its `$defs`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct ContractRef {
    shape: Shape,
    def: Option<String>,
}

impl ContractRef {
    /// The schema a `$ref` names by the published `$id`: `https://atip.chorok.dev/2/<stem>.schema.json` with an optional
    /// `#/$defs/<name>`; `None` for any other reference.
    pub(crate) fn published(reference: &str) -> Option<Self> {
        let rest = reference.strip_prefix(ID_BASE)?;
        let (file, fragment) = match rest.split_once('#') {
            Some((file, fragment)) => (file, Some(fragment)),
            None => (rest, None),
        };
        let stem = file.strip_suffix(".schema.json")?;
        let shape = Shape::ALL.into_iter().find(|shape| shape.stem() == stem)?;
        match fragment {
            None => Some(Self { shape, def: None }),
            Some(fragment) => Self::def_of(shape, fragment),
        }
    }

    /// The schema a `$ref` inside the file `home` names: `#` (the file), `#/$defs/<name>`, or a published `$id`.
    fn within(reference: &str, home: Shape) -> Option<Self> {
        match reference.strip_prefix('#') {
            Some("") => Some(Self {
                shape: home,
                def: None,
            }),
            Some(fragment) => Self::def_of(home, fragment),
            None => Self::published(reference),
        }
    }

    /// `/$defs/<name>` of `shape`, the name of letters and digits.
    fn def_of(shape: Shape, fragment: &str) -> Option<Self> {
        let name = fragment.strip_prefix("/$defs/")?;
        (!name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric())).then(|| Self {
            shape,
            def: Some(name.to_string()),
        })
    }

    /// The name of its component: `atip.<file>.<def>`, `atip.<file>` for a whole file. The one naming function.
    pub(crate) fn component(&self) -> String {
        match &self.def {
            Some(def) => format!("atip.{}.{def}", self.shape.stem()),
            None => format!("atip.{}", self.shape.stem()),
        }
    }

    /// The reference to its component.
    fn pointer(&self) -> String {
        format!("{COMPONENTS}{}", self.component())
    }

    /// A copy of the schema as the file holds it, without the `$id`, `$schema` and `$defs` of a whole file; `None` when
    /// the file has no such entry.
    fn schema(&self) -> Option<Value> {
        let file = CONTRACT.get(&self.shape)?;
        match &self.def {
            Some(def) => file.get("$defs")?.get(def).cloned(),
            None => {
                let mut whole = file.clone();
                if let Some(object) = whole.as_object_mut() {
                    for key in ["$id", "$schema", "$defs"] {
                        object.remove(key);
                    }
                }
                Some(whole)
            }
        }
    }
}

/// Every `$ref` of `schema` (in schema positions) that names a published `$id` rewritten to its component, and the
/// schemas it named added to `wanted`.
pub(crate) fn rewrite(schema: &mut Value, wanted: &mut BTreeSet<ContractRef>) {
    walk_schemas_mut(schema, &mut |node| {
        if let Some(Value::String(reference)) = node.get_mut("$ref") {
            if let Some(found) = ContractRef::published(reference) {
                *reference = found.pointer();
                wanted.insert(found);
            }
        }
    });
}

/// The components of the schemas `wanted` and of every schema of the contract they refer to, by component name: the
/// typed copies of the contract's schemas.
pub(crate) fn components(wanted: BTreeSet<ContractRef>) -> Map<String, Value> {
    let mut out = Map::new();
    let mut todo: Vec<ContractRef> = wanted.into_iter().collect();
    while let Some(next) = todo.pop() {
        let name = next.component();
        if out.contains_key(&name) {
            continue;
        }
        let Some(mut schema) = next.schema() else {
            continue;
        };
        let mut found = BTreeSet::new();
        typed(&mut schema, next.shape, &mut found);
        todo.extend(found);
        out.insert(name, schema);
    }
    out
}

/// `node` as the typed profile of ATIP-0052 1.1 item 5 has it, in a schema of the file `home`; the schemas its
/// references name are added to `found`:
///
/// - a `$ref` names the component of what it refers to;
/// - `not` and `propertyNames` are dropped, and `additionalProperties: false` and `patternProperties` (the `x-` members
///   of a closed object) become `additionalProperties: true`: the component is open, as a caller reads the schema;
/// - a `type` array of several types becomes a `oneOf` of one schema per type;
/// - a branch of an `allOf` that only constrains (it has none of `properties`, `$ref`, `type`, `items`, `enum`,
///   `const`, `additionalProperties`) is dropped.
fn typed(node: &mut Value, home: Shape, found: &mut BTreeSet<ContractRef>) {
    let Some(object) = node.as_object_mut() else {
        return;
    };
    object.remove("not");
    object.remove("propertyNames");
    let closed = object.get("additionalProperties") == Some(&Value::Bool(false));
    if object.remove("patternProperties").is_some() || closed {
        object.insert("additionalProperties".into(), Value::Bool(true));
    }
    if let Some(Value::String(reference)) = object.get_mut("$ref") {
        if let Some(target) = ContractRef::within(reference, home) {
            *reference = target.pointer();
            found.insert(target);
        }
    }
    for key in SCHEMA_KEYWORDS {
        if let Some(child) = object.get_mut(key) {
            typed(child, home, found);
        }
    }
    for key in LIST_KEYWORDS {
        if let Some(Value::Array(children)) = object.get_mut(key) {
            for child in children {
                typed(child, home, found);
            }
        }
    }
    for key in MAP_KEYWORDS {
        if let Some(Value::Object(children)) = object.get_mut(key) {
            for child in children.values_mut() {
                typed(child, home, found);
            }
        }
    }
    let several = object
        .get("type")
        .and_then(Value::as_array)
        .is_some_and(|types| {
            types
                .iter()
                .filter(|kind| kind.as_str() != Some("null"))
                .count()
                > 1
        });
    if several {
        if let Some(Value::Array(types)) = object.remove("type") {
            let branches = types.into_iter().map(|kind| json!({ "type": kind }));
            object.insert("oneOf".into(), Value::Array(branches.collect()));
        }
    }
    if let Some(Value::Array(branches)) = object.get_mut("allOf") {
        branches.retain(|branch| {
            branch
                .as_object()
                .is_some_and(|branch| SHAPE_KEYWORDS.iter().any(|key| branch.contains_key(*key)))
        });
        if branches.is_empty() {
            object.remove("allOf");
        }
    }
}

/// The members of a schema that hold data, not schemas: a union in them is a value.
const DATA_MEMBERS: [&str; 5] = ["example", "examples", "default", "enum", "const"];

/// The members whose values map names to schemas: a name there is a name, whatever it is.
const NAMED_SCHEMAS: [&str; 5] = [
    "properties",
    "patternProperties",
    "$defs",
    "schemas",
    "dependentSchemas",
];

/// The keywords whose arms a union has.
const UNION_KEYWORDS: [&str; 2] = ["oneOf", "anyOf"];

/// The title, so the name a generator gives, of the arm that stands for a selector value no arm names.
const UNKNOWN: &str = "Unknown";

/// The member of a `oneOf` that selects its arm (ATIP-0052 1.1 item 5, unions).
#[derive(Debug, PartialEq)]
struct Selector {
    /// The member every arm declares as a string `const` or `enum`.
    member: String,
    /// The values each arm names, in the order of the arms.
    values: Vec<Vec<String>>,
    /// The arm that does not require the member (a report has no `kind`), if there is one.
    optional: Option<usize>,
}

/// The strings a property schema allows by a string `const` or a non-empty `enum` of strings; `None` for any other schema.
fn values_of(schema: &Value) -> Option<Vec<&str>> {
    let schema = schema.as_object()?;
    if let Some(constant) = schema.get("const") {
        return Some(vec![constant.as_str()?]);
    }
    let list = schema.get("enum")?.as_array()?;
    let values: Option<Vec<&str>> = list.iter().map(Value::as_str).collect();
    values.filter(|values| !values.is_empty())
}

/// The selector of the `oneOf` `node`, when it has one: two or more arms (a `$ref` to a component, or inline), each an
/// object, that all declare one member as strings, no string for two arms, and of which at most one does not require it.
/// The member that sorts first is the selector when several qualify.
fn selector(node: &Value, components: &Map<String, Value>) -> Option<Selector> {
    let object = node.as_object()?;
    if object.contains_key("discriminator") {
        return None;
    }
    let arms = object.get("oneOf")?.as_array()?;
    if arms.len() < 2 {
        return None;
    }
    let mut schemas = Vec::with_capacity(arms.len());
    for arm in arms {
        let schema = match arm.get("$ref") {
            Some(Value::String(reference)) => {
                components.get(reference.strip_prefix(COMPONENTS)?)?
            }
            Some(_) => return None,
            None => arm,
        };
        let schema = schema.as_object()?;
        if schema.get("type") != Some(&json!("object")) {
            return None;
        }
        schemas.push(schema);
    }
    let mut names: Vec<&String> = schemas[0].get("properties")?.as_object()?.keys().collect();
    names.sort();
    names.into_iter().find_map(|name| {
        let values: Vec<Vec<&str>> = schemas
            .iter()
            .map(|schema| values_of(schema.get("properties")?.get(name)?))
            .collect::<Option<_>>()?;
        let mut seen = HashSet::new();
        if !values.iter().flatten().all(|value| seen.insert(*value)) {
            return None;
        }
        let missing: Vec<usize> = schemas
            .iter()
            .enumerate()
            .filter(|(_, schema)| {
                !schema
                    .get("required")
                    .and_then(Value::as_array)
                    .is_some_and(|required| required.iter().any(|item| item.as_str() == Some(name)))
            })
            .map(|(index, _)| index)
            .collect();
        if missing.len() > 1 {
            return None;
        }
        Some(Selector {
            member: name.clone(),
            values: values
                .into_iter()
                .map(|arm| arm.into_iter().map(str::to_string).collect())
                .collect(),
            optional: missing.first().copied(),
        })
    })
}

/// A reference token of a JSON pointer written in a URI fragment: `~` and `/` escaped (RFC 6901 3), every byte a fragment
/// does not hold as it is percent-encoded (RFC 6901 6).
fn token(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for byte in name.bytes() {
        match byte {
            b'~' => out.push_str("~0"),
            b'/' => out.push_str("~1"),
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'.'
            | b'_'
            | b'$'
            | b'&'
            | b'\''
            | b'('
            | b')'
            | b'*'
            | b'+'
            | b','
            | b';'
            | b'='
            | b':'
            | b'@' => out.push(char::from(byte)),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// `member` of the arm `arm` (a `$ref` to a component, or inline) as a plain string: the arm that has no selector is the
/// default of the union, and it also reads a selector no arm names.
fn open_member(arm: &mut Value, member: &str, components: &mut Map<String, Value>) {
    let schema = match arm.get("$ref").and_then(Value::as_str) {
        Some(reference) => reference
            .strip_prefix(COMPONENTS)
            .and_then(|name| components.get_mut(name)),
        None => Some(arm),
    };
    if let Some(properties) = schema
        .and_then(|schema| schema.get_mut("properties"))
        .and_then(Value::as_object_mut)
    {
        properties.insert(member.to_string(), json!({"type": "string"}));
    }
}

/// The `oneOf` `node`, at `pointer`, marked with its discriminator.
fn mark(node: &mut Value, selector: &Selector, pointer: &str, components: &mut Map<String, Value>) {
    let Some(arms) = node.get_mut("oneOf").and_then(Value::as_array_mut) else {
        return;
    };
    let target = |index: usize, arm: &Value| match arm.get("$ref").and_then(Value::as_str) {
        Some(reference) => reference.to_string(),
        None => format!("{pointer}/oneOf/{index}"),
    };
    let mut mapping = Map::new();
    for (index, (arm, values)) in arms.iter().zip(&selector.values).enumerate() {
        for value in values {
            mapping.insert(value.clone(), Value::String(target(index, arm)));
        }
    }
    let default = match selector.optional {
        Some(index) => {
            open_member(&mut arms[index], &selector.member, components);
            target(index, &arms[index])
        }
        None => {
            let mut properties = Map::new();
            properties.insert(selector.member.clone(), json!({"type": "string"}));
            arms.push(
                json!({"title": UNKNOWN, "type": "object", "properties": properties,
                "additionalProperties": true}),
            );
            format!("{pointer}/oneOf/{}", arms.len() - 1)
        }
    };
    node["discriminator"] =
        json!({"propertyName": selector.member, "mapping": mapping, "defaultMapping": default});
}

/// Every selector union of the schema `node` at `pointer` marked, and of the schemas inside it.
fn mark_in(node: &mut Value, pointer: &mut String, components: &mut Map<String, Value>) {
    if let Some(found) = selector(node, components) {
        mark(node, &found, pointer, components);
    }
    let Some(object) = node.as_object_mut() else {
        return;
    };
    let mut within = |segments: &[&str], child: &mut Value, pointer: &mut String| {
        let length = pointer.len();
        for segment in segments {
            pointer.push('/');
            pointer.push_str(&token(segment));
        }
        mark_in(child, pointer, components);
        pointer.truncate(length);
    };
    for key in SCHEMA_KEYWORDS {
        if let Some(child) = object.get_mut(key) {
            within(&[key], child, pointer);
        }
    }
    for key in LIST_KEYWORDS {
        if let Some(Value::Array(children)) = object.get_mut(key) {
            for (index, child) in children.iter_mut().enumerate() {
                within(&[key, &index.to_string()], child, pointer);
            }
        }
    }
    for key in MAP_KEYWORDS {
        if let Some(Value::Object(children)) = object.get_mut(key) {
            for (name, child) in children.iter_mut() {
                within(&[key, name], child, pointer);
            }
        }
    }
}

/// Calls `visit` on every object of `root` that has a `oneOf` or an `anyOf` list, outside the data members of a schema.
fn for_each_union(root: &mut Value, visit: &mut impl FnMut(&mut Map<String, Value>)) {
    let mut todo = vec![(root, false)];
    while let Some((value, named)) = todo.pop() {
        match value {
            Value::Array(items) => todo.extend(items.iter_mut().map(|item| (item, false))),
            Value::Object(object) => {
                if !named
                    && UNION_KEYWORDS
                        .iter()
                        .any(|key| object.get(*key).is_some_and(Value::is_array))
                {
                    visit(object);
                }
                for (key, member) in object.iter_mut() {
                    if named || !DATA_MEMBERS.contains(&key.as_str()) {
                        todo.push((member, !named && NAMED_SCHEMAS.contains(&key.as_str())));
                    }
                }
            }
            _ => {}
        }
    }
}

/// The arms of `union` that a generator matches by what they hold: those of a `oneOf` or `anyOf` with a discriminator
/// are not, and a union of one schema and `null` is a nullable schema, not a union.
fn open_arms(union: &mut Map<String, Value>) -> Vec<&mut Value> {
    if union.contains_key("discriminator") {
        return Vec::new();
    }
    let null = json!({"type": "null"});
    let mut open = Vec::new();
    for (key, list) in union.iter_mut() {
        if !UNION_KEYWORDS.contains(&key.as_str()) {
            continue;
        }
        let Some(arms) = list.as_array_mut() else {
            continue;
        };
        if arms.iter().filter(|arm| **arm != null).count() >= 2 {
            open.extend(arms.iter_mut());
        }
    }
    open
}

/// Every string `enum` of the schema `node` (and of the schemas inside it) an open string: the list stays as `x-atip-enum`.
fn open_enums(node: &mut Value) {
    walk_schemas_mut(node, &mut |schema| {
        let strings = schema
            .get("enum")
            .and_then(Value::as_array)
            .is_some_and(|list| !list.is_empty() && list.iter().all(Value::is_string));
        if strings {
            if let Some(list) = schema.remove("enum") {
                schema.insert("x-atip-enum".into(), list);
            }
            schema.entry("type").or_insert_with(|| json!("string"));
        }
    });
}

/// The component a `$ref` names, when it is one of the document's.
fn component_of(node: &Map<String, Value>) -> Option<&str> {
    node.get("$ref")?.as_str()?.strip_prefix(COMPONENTS)
}

/// The derived document's unions as a generator reads them (ATIP-0052 1.1 item 5, unions), in components and under
/// paths, the contract's and a tool's own:
///
/// - a `oneOf` in a component whose arms all declare one member as a string `const` or `enum` (its selector) gets a
///   `discriminator`: each string maps to the arm that names it; an arm without the selector (a report has no `kind`) is
///   the `defaultMapping`, and its selector a plain string; with none, a last arm `Unknown` (the selector as a string,
///   every other member open) is the default, so a value no arm names is read, not refused. A selector that is not a
///   string (`ok`) gives no discriminator: a tag is a string;
/// - in every other union (a `oneOf` or `anyOf` of two or more schemas that is not marked, nullable ones excepted), every
///   string `enum` its arms hold, inline or in a component they reach through `$ref`, is an open string: a generator
///   matches an arm by the values of every member, so an unknown value would match no arm.
///
/// Each only loosens: it admits every document the schema admits. Applying it again changes nothing.
pub(crate) fn open_unions(document: &mut Value) {
    if let Some(Value::Object(components)) = document.pointer_mut("/components/schemas") {
        let names: Vec<String> = components.keys().cloned().collect();
        for name in names {
            let Some(mut root) = components.remove(&name) else {
                continue;
            };
            let mut pointer = format!("{COMPONENTS}{}", token(&name));
            mark_in(&mut root, &mut pointer, components);
            components.insert(name, root);
        }
    }
    let mut reached = BTreeSet::new();
    for_each_union(document, &mut |union| {
        for arm in open_arms(union) {
            walk_schemas(arm, &mut |node| {
                if let Some(name) = component_of(node) {
                    reached.insert(name.to_string());
                }
            });
        }
    });
    if let Some(Value::Object(components)) = document.pointer_mut("/components/schemas") {
        let mut todo: Vec<String> = reached.iter().cloned().collect();
        while let Some(name) = todo.pop() {
            if let Some(schema) = components.get(&name) {
                walk_schemas(schema, &mut |node| {
                    if let Some(next) = component_of(node) {
                        if reached.insert(next.to_string()) {
                            todo.push(next.to_string());
                        }
                    }
                });
            }
        }
        for name in &reached {
            if let Some(schema) = components.get_mut(name) {
                open_enums(schema);
            }
        }
    }
    for_each_union(document, &mut |union| {
        for arm in open_arms(union) {
            open_enums(arm);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every schema of the contract, whole files and entries of `$defs`.
    fn everything() -> BTreeSet<ContractRef> {
        let mut all = BTreeSet::new();
        for shape in Shape::ALL {
            all.insert(ContractRef { shape, def: None });
            let file = &CONTRACT[&shape];
            for def in file["$defs"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(def, _)| def)
            {
                all.insert(ContractRef {
                    shape,
                    def: Some(def.clone()),
                });
            }
        }
        all
    }

    #[test]
    fn the_component_of_a_published_reference_is_named_by_file_and_def() {
        let named = |reference: &str| ContractRef::published(reference).map(|r| r.component());
        assert_eq!(
            named("https://atip.chorok.dev/2/catalog.schema.json#/$defs/data").as_deref(),
            Some("atip.catalog.data")
        );
        assert_eq!(
            named("https://atip.chorok.dev/2/guide.schema.json").as_deref(),
            Some("atip.guide")
        );
        assert_eq!(
            named("https://atip.chorok.dev/2/registry-entry.schema.json#/$defs/reason").as_deref(),
            Some("atip.registry-entry.reason")
        );
        assert_eq!(named("https://atip.chorok.dev/2/nothing.schema.json"), None);
        assert_eq!(named("https://example.com/2/guide.schema.json"), None);
        assert_eq!(
            named("https://atip.chorok.dev/2/guide.schema.json#/properties/id"),
            None
        );
    }

    #[test]
    fn what_the_contract_reaches_is_self_contained_and_in_the_typed_profile() {
        let made = components(everything());
        assert!(made.contains_key("atip.catalog.data"));
        assert!(made.contains_key("atip.guide"));
        for (name, schema) in &made {
            let mut seen = Vec::new();
            walk_schemas(schema, &mut |node| {
                seen.push(node);
            });
            for node in seen {
                if let Some(Value::String(reference)) = node.get("$ref") {
                    let target = reference
                        .strip_prefix(COMPONENTS)
                        .unwrap_or_else(|| panic!("{name}: {reference} leaves the document"));
                    assert!(made.contains_key(target), "{name}: {reference} dangles");
                }
                for key in [
                    "$id",
                    "$schema",
                    "$defs",
                    "not",
                    "propertyNames",
                    "patternProperties",
                ] {
                    assert!(!node.contains_key(key), "{name} keeps {key}");
                }
                assert_ne!(
                    node.get("additionalProperties"),
                    Some(&json!(false)),
                    "{name} stays closed"
                );
                let kinds = node.get("type").and_then(Value::as_array);
                assert!(
                    kinds.is_none_or(|kinds| kinds
                        .iter()
                        .filter(|k| k.as_str() != Some("null"))
                        .count()
                        <= 1),
                    "{name} keeps a type of several types"
                );
                for branch in node
                    .get("allOf")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    assert!(
                        SHAPE_KEYWORDS.iter().any(|key| branch.get(*key).is_some()),
                        "{name} keeps an allOf branch that only constrains"
                    );
                }
            }
        }
    }

    #[test]
    fn a_closed_object_is_open_in_a_component_at_every_depth() {
        let mut schema = json!({"type": "object", "additionalProperties": false,
            "properties": {"inner": {"type": "object", "additionalProperties": false, "properties": {}}}});
        typed(&mut schema, Shape::Catalog, &mut BTreeSet::new());
        assert_eq!(schema["additionalProperties"], json!(true));
        assert_eq!(
            schema["properties"]["inner"]["additionalProperties"],
            json!(true)
        );
    }
    #[test]
    fn the_x_members_a_closed_object_allowed_are_additional_properties_true() {
        let made = components(BTreeSet::from([ContractRef::published(
            "https://atip.chorok.dev/2/guide.schema.json",
        )
        .expect("a published reference")]));
        assert_eq!(made["atip.guide"]["additionalProperties"], json!(true));
        let hosted = &CONTRACT[&Shape::Guide];
        assert!(hosted["patternProperties"].is_object());
        assert_eq!(hosted["additionalProperties"], json!(false));
    }

    #[test]
    fn a_type_of_several_types_is_a_one_of_of_single_types_and_a_nullable_one_stays() {
        let mut scalar = json!({"type": ["null", "boolean", "number", "string"]});
        let mut nullable = json!({"type": ["string", "null"]});
        let mut found = BTreeSet::new();
        typed(&mut scalar, Shape::Catalog, &mut found);
        typed(&mut nullable, Shape::Catalog, &mut found);
        assert_eq!(
            scalar,
            json!({"oneOf": [{"type": "null"}, {"type": "boolean"}, {"type": "number"}, {"type": "string"}]})
        );
        assert_eq!(nullable, json!({"type": ["string", "null"]}));
    }

    #[test]
    fn the_schemas_a_dropped_keyword_named_are_not_carried() {
        let step = components(BTreeSet::from([ContractRef::published(
            "https://atip.chorok.dev/2/step.schema.json#/$defs/arguments",
        )
        .expect("a published reference")]));
        let names: Vec<&str> = step.keys().map(String::as_str).collect();
        assert!(names.contains(&"atip.step.argumentValue"), "{names:?}");
        assert!(!names.contains(&"atip.step.argumentName"), "{names:?}");
    }

    /// A document of every component of the contract, its unions opened.
    fn opened_contract() -> Value {
        let mut document = json!({"components": {"schemas": components(everything())}});
        open_unions(&mut document);
        document
    }

    fn component(name: &str) -> Value {
        json!(format!("{COMPONENTS}{name}"))
    }

    #[test]
    fn every_selector_union_of_the_contract_names_its_arms_by_the_member_and_ends_in_unknown() {
        let document = opened_contract();
        let schemas = &document["components"]["schemas"];
        type Marked<'a> = (&'a str, &'a str, &'a [(&'a str, &'a str)]);
        let marked: [Marked; 4] = [
            (
                "atip.catalog.data",
                "kind",
                &[
                    ("tree", "atip.catalog.tree"),
                    ("collection", "atip.catalog.collection"),
                    ("operation", "atip.catalog.operation"),
                    ("schemas", "atip.catalog.schemas"),
                    ("errors", "atip.catalog.errors"),
                    ("error", "atip.catalog.error"),
                    ("warnings", "atip.catalog.warnings"),
                    ("warning", "atip.catalog.warning"),
                ],
            ),
            (
                "atip.stream-line",
                "type",
                &[
                    ("start", "atip.stream-line.start"),
                    ("event", "atip.stream-line.event"),
                    ("end", "atip.stream-line.end"),
                ],
            ),
            (
                "atip.batch-report.item",
                "status",
                &[
                    ("written", "atip.batch-report.done"),
                    ("unchanged", "atip.batch-report.done"),
                    ("failed", "atip.batch-report.failed"),
                    ("skipped", "atip.batch-report.skipped"),
                ],
            ),
            (
                "atip.catalog.constraint",
                "rule",
                &[
                    ("atLeastOne", "atip.catalog.constraintNames"),
                    ("exactlyOne", "atip.catalog.constraintNames"),
                    ("atMostOne", "atip.catalog.constraintNames"),
                    ("requires", "atip.catalog.constraintRequires"),
                    ("forbids", "atip.catalog.constraintForbids"),
                ],
            ),
        ];
        for (name, member, arms) in marked {
            let union = &schemas[name];
            let mapping: Map<String, Value> = arms
                .iter()
                .map(|(value, arm)| (value.to_string(), component(arm)))
                .collect();
            let distinct: BTreeSet<&str> = arms.iter().map(|(_, arm)| *arm).collect();
            let listed = union["oneOf"].as_array().expect("a oneOf");
            assert_eq!(
                listed.len(),
                distinct.len() + 1,
                "{name}: its arms and Unknown"
            );
            assert_eq!(
                union["discriminator"],
                json!({"propertyName": member, "mapping": mapping,
                    "defaultMapping": format!("{COMPONENTS}{name}/oneOf/{}", distinct.len())}),
                "{name}"
            );
            assert_eq!(
                listed[distinct.len()],
                json!({"title": "Unknown", "type": "object", "properties": {member: {"type": "string"}},
                    "additionalProperties": true}),
                "{name}"
            );
        }
    }

    #[test]
    fn an_output_without_kind_is_the_default_arm_and_reads_its_kind_as_a_string() {
        let document = opened_contract();
        let schemas = &document["components"]["schemas"];
        let output = &schemas["atip.catalog.output"];
        assert_eq!(
            output["discriminator"],
            json!({"propertyName": "kind",
                "mapping": {"report": component("atip.catalog.outputReport"),
                    "stream": component("atip.catalog.outputStream"),
                    "artifact": component("atip.catalog.outputArtifact")},
                "defaultMapping": component("atip.catalog.outputReport")})
        );
        assert_eq!(output["oneOf"].as_array().map(Vec::len), Some(3));
        assert_eq!(
            schemas["atip.catalog.outputReport"]["properties"]["kind"],
            json!({"type": "string"})
        );
        assert_eq!(
            schemas["atip.catalog.outputStream"]["properties"]["kind"],
            json!({"const": "stream"})
        );
    }

    #[test]
    fn the_envelope_is_selected_by_a_boolean_and_gets_no_discriminator() {
        let document = opened_contract();
        let schemas = &document["components"]["schemas"];
        assert!(schemas["atip.envelope"].get("discriminator").is_none());
        assert_eq!(
            schemas["atip.envelope"]["oneOf"].as_array().map(Vec::len),
            Some(2)
        );
        assert_eq!(
            schemas["atip.envelope.success"]["properties"]["ok"],
            json!({"const": true})
        );
    }

    #[test]
    fn no_union_of_the_contract_is_left_selectable_and_no_arm_a_generator_matches_holds_a_string_enum(
    ) {
        let mut document = opened_contract();
        let components = document["components"]["schemas"]
            .as_object()
            .expect("components")
            .clone();
        let mut unions = 0;
        for_each_union(&mut document, &mut |union| {
            unions += 1;
            let node = Value::Object(union.clone());
            assert_eq!(selector(&node, &components), None, "{node}");
            for arm in open_arms(union) {
                let mut reached = BTreeSet::new();
                let mut todo = vec![arm.clone()];
                while let Some(schema) = todo.pop() {
                    walk_schemas(&schema, &mut |node| {
                        assert!(
                            !node.get("enum").is_some_and(|list| list
                                .as_array()
                                .is_some_and(|list| list.iter().all(Value::is_string))),
                            "an open arm holds {node:?}"
                        );
                        if let Some(name) = component_of(node) {
                            if reached.insert(name.to_string()) {
                                todo.push(components[name].clone());
                            }
                        }
                    });
                }
            }
        });
        assert!(unions > 10, "{unions} unions");
        let schemas = &document["components"]["schemas"];
        // opened because an open union reaches them; the enums a discriminator spares stay typed
        assert_eq!(
            schemas["atip.catalog.jsonType"],
            json!({"type": "string", "x-atip-enum": ["null", "boolean", "object", "array", "number", "string", "integer"]})
        );
        assert!(schemas["atip.envelope.work"]["properties"]["state"]["x-atip-enum"].is_array());
        assert!(
            schemas["atip.catalog.argument"]["properties"]["valueType"]["x-atip-enum"].is_array()
        );
        for typed in [
            "atip.catalog.binding",
            "atip.catalog.effect",
            "atip.catalog.level",
        ] {
            assert!(schemas[typed]["enum"].is_array(), "{typed} stays an enum");
        }
    }

    #[test]
    fn the_pass_changes_nothing_when_it_runs_again() {
        let once = opened_contract();
        let mut twice = once.clone();
        open_unions(&mut twice);
        assert_eq!(once, twice);
    }

    #[test]
    fn a_tools_own_union_holds_an_unknown_enum_value_where_the_enum_is_not_shared() {
        let session = json!({"type": "object", "required": ["id"],
            "properties": {"id": {"type": "string"}, "endedBy": {"type": "string", "enum": ["user", "expiry"]}}});
        let mut document = json!({
            "paths": {"/v1/start": {"post": {"responses": {"200": {"content": {"application/json": {"schema": {
                "type": "object", "properties": {"data": {"oneOf": [
                    {"$ref": "#/components/schemas/start.Only"}, {"$ref": "#/components/schemas/start.Tokens"}]}}}}}}}}}},
            "components": {"schemas": {
                "start.Only": {"type": "object", "required": ["session"], "additionalProperties": false,
                    "properties": {"session": {"$ref": "#/components/schemas/start.Session"}}},
                "start.Tokens": {"type": "object", "required": ["session", "tokens"], "additionalProperties": false,
                    "properties": {"session": session, "tokens": {"type": "object"}}},
                "start.Session": session,
                "get.Session": session,
                "get.Maybe": {"anyOf": [{"$ref": "#/components/schemas/get.Session"}, {"type": "null"}]},
            }}
        });
        open_unions(&mut document);
        let opened = json!({"type": "string", "x-atip-enum": ["user", "expiry"]});
        let schemas = &document["components"]["schemas"];
        assert_eq!(schemas["start.Session"]["properties"]["endedBy"], opened);
        assert_eq!(
            schemas["start.Tokens"]["properties"]["session"]["properties"]["endedBy"],
            opened
        );
        assert_eq!(
            schemas["get.Session"]["properties"]["endedBy"],
            json!({"type": "string", "enum": ["user", "expiry"]}),
            "what no union reaches, and a nullable schema, keep their enum"
        );
        let data = &document["paths"]["/v1/start"]["post"]["responses"]["200"]["content"]
            ["application/json"]["schema"]["properties"]["data"];
        assert!(
            data.get("discriminator").is_none(),
            "no member selects these arms"
        );
    }

    #[test]
    fn an_inline_arm_is_named_by_a_pointer_whose_tokens_are_escaped() {
        let arm = |tag: &str| json!({"type": "object", "required": ["t"], "properties": {"t": {"const": tag}}});
        let mut document = json!({"components": {"schemas": {"x.Event": {"type": "object",
            "properties": {"a/b c": {"oneOf": [arm("a"), arm("b")]}}}}}});
        open_unions(&mut document);
        let at = "#/components/schemas/x.Event/properties/a~1b%20c/oneOf";
        let union = &document["components"]["schemas"]["x.Event"]["properties"]["a/b c"];
        assert_eq!(
            union["discriminator"],
            json!({"propertyName": "t", "mapping": {"a": format!("{at}/0"), "b": format!("{at}/1")},
                "defaultMapping": format!("{at}/2")})
        );
    }

    #[test]
    fn arms_that_no_string_member_selects_get_no_discriminator() {
        let arm = |extra: Value, required: &[&str]| json!({"type": "object", "required": required, "properties": {"t": extra}});
        let judged = |arms: Vec<Value>| selector(&json!({"oneOf": arms}), &Map::new());
        let tag = |value: &str| json!({"const": value});
        assert!(judged(vec![arm(tag("a"), &["t"]), arm(tag("b"), &["t"])]).is_some());
        assert_eq!(
            judged(vec![arm(tag("a"), &["t"]), arm(tag("a"), &["t"])]),
            None,
            "one string, two arms"
        );
        assert_eq!(
            judged(vec![
                arm(json!({"const": true}), &["t"]),
                arm(json!({"const": false}), &["t"])
            ]),
            None,
            "a boolean is not a tag"
        );
        assert_eq!(
            judged(vec![
                arm(json!({"enum": [1, 2]}), &["t"]),
                arm(tag("b"), &["t"])
            ]),
            None,
            "not strings"
        );
        assert_eq!(
            judged(vec![arm(tag("a"), &[]), arm(tag("b"), &[])]),
            None,
            "two arms may lack it: which is the default?"
        );
        assert_eq!(
            judged(vec![arm(tag("a"), &["t"])]),
            None,
            "one arm is not a union"
        );
        assert_eq!(
            judged(vec![arm(tag("a"), &["t"]), json!({"type": "string"})]),
            None,
            "an arm that is not an object"
        );
    }
}
