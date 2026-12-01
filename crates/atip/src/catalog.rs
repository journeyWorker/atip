//! A tool's catalog as its `schema` answers hold it, and every surface derived from it (core 4.2.2, 12.2.2, 12.6;
//! HTTP binding 5.2).
//!
//! [`Catalog`] holds the `data` of the tree, group, operation, `schemas`, `errors` and `warnings` answers as JSON, the
//! form every binding serves them in, so one value serves a tool that builds its documents ([`crate::doc`]) and a
//! checker that reads them. From it:
//!
//! - [`Catalog::full_arguments`] and [`derive_input`]: an operation's full argument set and its `Input` schema;
//! - [`Catalog::project`]: the catalog a binding serves, from the CLI catalog (no `cli`, no batch, no artifact, no
//!   operation with a `path` argument where tool and caller share no file system);
//! - [`Catalog::schema_answer`]: what the `schema` operation answers for its arguments;
//! - [`Catalog::openapi`]: the OpenAPI 3.1 document of `GET {base}/openapi.json`.
//!
//! Each derivation is a pure function of the catalog, in catalog order, and agrees with `scripts/check.ts`.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};

use crate::doc::{Binding, ValueType};
use crate::error::pointer_tokens;
use crate::outcome::{http_status, http_success, status_description, HttpFraming};
use crate::schema::{CONTRACT, CONTRACT_VERSION};

/// The largest integer every JSON parser reads exactly, `2^53 − 1` (Annex V3).
pub const SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// One reserved argument (core 4.3.1): its fixed shape, whether it is a control argument, and the core code an operation
/// that declares it can emit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReservedArgument {
    pub name: &'static str,
    pub value_type: ValueType,
    pub repeatable: bool,
    /// The `domain.minimum` the shape fixes (`limit`).
    pub minimum: Option<i64>,
    /// The `domain.pattern` the shape fixes (`idempotencyKey`).
    pub pattern: Option<&'static str>,
    /// One of the six control arguments (core 4.3.2).
    pub control: bool,
    /// The core code the feature implies (core 12.5.2).
    pub code: Option<&'static str>,
}

const fn reserved(
    name: &'static str,
    value_type: ValueType,
    control: bool,
    code: Option<&'static str>,
) -> ReservedArgument {
    ReservedArgument {
        name,
        value_type,
        repeatable: false,
        minimum: None,
        pattern: None,
        control,
        code,
    }
}

/// The domain of `idempotencyKey` (core 4.3.1): 1 to 255 printable ASCII characters, no space, no control character.
pub const IDEMPOTENCY_KEY_PATTERN: &str = "^[!-~]{1,255}$";

/// The reserved arguments of core 4.3.1, in the spec's order.
pub const RESERVED_ARGUMENTS: [ReservedArgument; 10] = [
    reserved("commit", ValueType::Boolean, true, Some("PLAN_STALE")),
    reserved("planDigest", ValueType::String, true, Some("PLAN_STALE")),
    ReservedArgument {
        minimum: Some(1),
        ..reserved("limit", ValueType::Integer, true, None)
    },
    reserved("cursor", ValueType::String, true, Some("CURSOR_INVALID")),
    reserved("all", ValueType::Boolean, true, None),
    ReservedArgument {
        repeatable: true,
        ..reserved("fields", ValueType::String, true, None)
    },
    reserved("dryRun", ValueType::Boolean, false, None),
    ReservedArgument {
        pattern: Some(IDEMPOTENCY_KEY_PATTERN),
        ..reserved(
            "idempotencyKey",
            ValueType::String,
            false,
            Some("IDEMPOTENCY_KEY_CONFLICT"),
        )
    },
    reserved("wait", ValueType::Boolean, false, None),
    reserved("timeout", ValueType::String, false, None),
];

/// The reserved argument named `name`.
pub fn reserved_argument(name: &str) -> Option<&'static ReservedArgument> {
    RESERVED_ARGUMENTS
        .iter()
        .find(|reserved| reserved.name == name)
}

impl ReservedArgument {
    /// The `domain` the shape fixes, `None` when it fixes none.
    pub fn domain(&self) -> Option<Value> {
        let mut domain = Map::new();
        if let Some(minimum) = self.minimum {
            domain.insert("minimum".into(), json!(minimum));
        }
        if let Some(pattern) = self.pattern {
            domain.insert("pattern".into(), json!(pattern));
        }
        (!domain.is_empty()).then_some(Value::Object(domain))
    }

    /// The argument object an operation that names it takes: `{name, valueType, repeatable?, domain?}`.
    pub fn to_value(&self) -> Value {
        let mut argument = Map::new();
        argument.insert("name".into(), json!(self.name));
        argument.insert("valueType".into(), json!(self.value_type.as_str()));
        if self.repeatable {
            argument.insert("repeatable".into(), json!(true));
        }
        if let Some(domain) = self.domain() {
            argument.insert("domain".into(), domain);
        }
        Value::Object(argument)
    }
}

/// The core codes an operation leaves implied (core 12.5.2): the ones every operation has, the code of each reserved
/// argument it declares, and `BATCH_INCOMPLETE` for a CLI batch. `arguments` is its full argument set.
pub fn implied_codes(operation: &Value, arguments: &[Value]) -> Vec<&'static str> {
    let mut codes = vec![
        "INPUT_INVALID",
        "INPUT_CONFLICT",
        "INPUT_TOO_LARGE",
        "OPERATION_NOT_FOUND",
        "OPERATION_REQUIRED",
        "AUTHENTICATION_REQUIRED",
        "INTERNAL",
    ];
    for argument in arguments {
        if let Some(code) = reserved_argument(name_of(argument)).and_then(|reserved| reserved.code)
        {
            if !codes.contains(&code) {
                codes.push(code);
            }
        }
    }
    if operation["input"]["batch"] == json!(true) {
        codes.push("BATCH_INCOMPLETE");
    }
    codes
}

/// The `name` of an argument object.
pub fn name_of(argument: &Value) -> &str {
    argument["name"].as_str().unwrap_or_default()
}

/// The `valueType` of an argument object, `string` when absent.
pub fn value_type_of(argument: &Value) -> &str {
    argument["valueType"].as_str().unwrap_or("string")
}

/// Whether an argument object is repeatable.
pub fn is_repeatable(argument: &Value) -> bool {
    argument["repeatable"] == json!(true)
}

/// Whether an argument object is required.
pub fn is_required(argument: &Value) -> bool {
    argument["required"] == json!(true)
}

/// Whether `value` is the default of an argument object (core 4.2, 12.5.3): `false` for a boolean, the `default` it
/// states for any other argument, none for one without.
pub fn is_default(argument: &Value, value: &Value) -> bool {
    if value_type_of(argument) == "boolean" {
        return *value == Value::Bool(false);
    }
    match (argument.get("default"), value) {
        (Some(Value::Number(default)), Value::Number(value)) => {
            default == value || default.as_f64() == value.as_f64()
        }
        (Some(default), value) => default == value,
        (None, _) => false,
    }
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// The schema of one value of an argument (core 4.2.2): its value type (an `integer` within ±(2^53−1) unless its
/// domain bounds it), `possibleValues`, and the keywords of its domain.
pub fn value_schema(argument: &Value) -> Value {
    let mut schema = Map::new();
    let domain = argument["domain"].as_object();
    let has = |key: &str| domain.is_some_and(|domain| domain.contains_key(key));
    match value_type_of(argument) {
        "boolean" => {
            schema.insert("type".into(), json!("boolean"));
        }
        "integer" => {
            schema.insert("type".into(), json!("integer"));
            if !has("minimum") && !has("exclusiveMinimum") {
                schema.insert("minimum".into(), json!(-SAFE_INTEGER));
            }
            if !has("maximum") && !has("exclusiveMaximum") {
                schema.insert("maximum".into(), json!(SAFE_INTEGER));
            }
        }
        "number" => {
            schema.insert("type".into(), json!("number"));
        }
        "enum" => {
            schema.insert("type".into(), json!("string"));
            schema.insert(
                "enum".into(),
                argument
                    .get("possibleValues")
                    .cloned()
                    .unwrap_or_else(|| json!([])),
            );
        }
        "json" => {
            schema.insert(
                "type".into(),
                json!(["string", "number", "boolean", "object", "array"]),
            );
        }
        _ => {
            schema.insert("type".into(), json!("string"));
        }
    }
    for (key, value) in domain.into_iter().flatten() {
        schema.insert(key.clone(), value.clone());
    }
    Value::Object(schema)
}

/// The `Input` schema an operation's full argument set derives (core 4.2.2): an object with one property per argument
/// (an array of the value schema for a repeatable one, `minItems: 1` when it is also required; `help` as
/// `description`; `default`), closed, `required` the required arguments in order.
pub fn derive_input(arguments: &[Value]) -> Value {
    let mut properties = Map::new();
    let mut required = Vec::new();
    for argument in arguments {
        let element = value_schema(argument);
        let mut property = if is_repeatable(argument) {
            let mut array = Map::new();
            array.insert("type".into(), json!("array"));
            array.insert("items".into(), element);
            if is_required(argument) {
                array.insert("minItems".into(), json!(1));
            }
            array
        } else {
            match element {
                Value::Object(element) => element,
                _ => Map::new(),
            }
        };
        if let Some(help) = argument.get("help").filter(|help| help.is_string()) {
            property.insert("description".into(), help.clone());
        }
        if let Some(default) = argument.get("default") {
            property.insert("default".into(), default.clone());
        }
        properties.insert(name_of(argument).to_string(), Value::Object(property));
        if is_required(argument) {
            required.push(json!(name_of(argument)));
        }
    }
    let mut input = Map::new();
    input.insert("type".into(), json!("object"));
    input.insert("additionalProperties".into(), json!(false));
    input.insert("properties".into(), Value::Object(properties));
    if !required.is_empty() {
        input.insert("required".into(), Value::Array(required));
    }
    Value::Object(input)
}

/// The keywords whose value is one schema.
const SCHEMA_KEYWORDS: [&str; 11] = [
    "items",
    "additionalProperties",
    "contains",
    "propertyNames",
    "not",
    "if",
    "then",
    "else",
    "unevaluatedProperties",
    "unevaluatedItems",
    "contentSchema",
];
/// The keywords whose value is a list of schemas.
const LIST_KEYWORDS: [&str; 4] = ["allOf", "anyOf", "oneOf", "prefixItems"];
/// The keywords whose value maps names to schemas.
const MAP_KEYWORDS: [&str; 4] = [
    "properties",
    "patternProperties",
    "$defs",
    "dependentSchemas",
];

/// Calls `visit` on every schema of `node` in a schema position (the node itself, and every keyword value that is a
/// schema), never on a property that merely has a keyword's name.
pub fn walk_schemas<'v>(node: &'v Value, visit: &mut impl FnMut(&'v Map<String, Value>)) {
    let Some(object) = node.as_object() else {
        return;
    };
    visit(object);
    for key in SCHEMA_KEYWORDS {
        if let Some(child) = object.get(key) {
            walk_schemas(child, visit);
        }
    }
    for key in LIST_KEYWORDS {
        for child in list(object.get(key).unwrap_or(&Value::Null)) {
            walk_schemas(child, visit);
        }
    }
    for key in MAP_KEYWORDS {
        if let Some(children) = object.get(key).and_then(Value::as_object) {
            for child in children.values() {
                walk_schemas(child, visit);
            }
        }
    }
}

/// [`walk_schemas`] with each schema mutable.
pub fn walk_schemas_mut(node: &mut Value, visit: &mut impl FnMut(&mut Map<String, Value>)) {
    let Some(object) = node.as_object_mut() else {
        return;
    };
    visit(object);
    for key in SCHEMA_KEYWORDS {
        if let Some(child) = object.get_mut(key) {
            walk_schemas_mut(child, visit);
        }
    }
    for key in LIST_KEYWORDS {
        if let Some(children) = object.get_mut(key).and_then(Value::as_array_mut) {
            for child in children {
                walk_schemas_mut(child, visit);
            }
        }
    }
    for key in MAP_KEYWORDS {
        if let Some(children) = object.get_mut(key).and_then(Value::as_object_mut) {
            for child in children.values_mut() {
                walk_schemas_mut(child, visit);
            }
        }
    }
}

/// The name a `#/schemas/<Name>` reference names.
pub fn name_of_ref(reference: &str) -> &str {
    reference.strip_prefix("#/schemas/").unwrap_or(reference)
}

/// Every `#/schemas/<Name>` a schema names in a schema position, by name.
pub fn schema_refs(schema: &Value) -> Vec<String> {
    let mut names = Vec::new();
    walk_schemas(schema, &mut |node| {
        if let Some(name) = node
            .get("$ref")
            .and_then(Value::as_str)
            .and_then(|reference| reference.strip_prefix("#/schemas/"))
            .filter(|name| !name.is_empty() && !name.contains('/'))
        {
            names.push(name.to_string());
        }
    });
    names
}

/// The schemas of `schemas` reached from `roots` through `#/schemas/` references, the roots included.
pub fn reach(schemas: &Map<String, Value>, roots: &[String]) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    let mut todo: Vec<String> = roots.to_vec();
    while let Some(name) = todo.pop() {
        let Some(schema) = schemas.get(&name) else {
            continue;
        };
        if seen.insert(name) {
            todo.extend(schema_refs(schema));
        }
    }
    seen
}

/// The names an operation's outputs refer to: every `schemaRef` and `eventRef`.
pub fn output_refs(operation: &Value) -> Vec<String> {
    list(&operation["outputs"])
        .iter()
        .flat_map(|output| [&output["schemaRef"], &output["eventRef"]])
        .filter_map(Value::as_str)
        .map(|reference| name_of_ref(reference).to_string())
        .collect()
}

/// The schemas a success's `data` follows: every report output that is not a CLI batch or an artifact.
fn data_refs(operation: &Value) -> Vec<&str> {
    list(&operation["outputs"])
        .iter()
        .filter(|output| output["batch"] != json!(true) && output["kind"] != json!("artifact"))
        .filter_map(|output| output["schemaRef"].as_str())
        .map(name_of_ref)
        .collect()
}

fn without(object: &Value, keys: &[&str]) -> Value {
    match object {
        Value::Object(members) => Value::Object(
            members
                .iter()
                .filter(|(key, _)| !keys.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// An operation document as a catalog served by HTTP or MCP holds it: no argument's `cli`, no `input.batch` or
/// `input.maxItems`, no batch or artifact output (core 12.2.2).
pub fn project_operation(operation: &Value) -> Value {
    let mut out = operation.clone();
    if let Some(arguments) = out.get_mut("arguments").and_then(Value::as_array_mut) {
        for argument in arguments.iter_mut().filter(|argument| argument.is_object()) {
            *argument = without(argument, &["cli"]);
        }
    }
    if let Some(input) = out.get_mut("input") {
        *input = without(input, &["batch", "maxItems"]);
    }
    if let Some(outputs) = out.get_mut("outputs").and_then(Value::as_array_mut) {
        outputs
            .retain(|output| output["batch"] != json!(true) && output["kind"] != json!("artifact"));
    }
    out
}

/// A tool's catalog: the `data` of each of its `schema` answers, as JSON.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Catalog {
    pub tool: String,
    pub tool_version: String,
    /// The `tree` document.
    pub tree: Value,
    /// The `group` documents, by id.
    pub groups: BTreeMap<String, Value>,
    /// The `operation` documents, by id.
    pub operations: BTreeMap<String, Value>,
    /// The `schemas` documents, by operation id.
    pub schemas: BTreeMap<String, Value>,
    /// The error registry's rows.
    pub errors: Vec<Value>,
    /// The warning registry's rows.
    pub warnings: Vec<Value>,
    /// Whether an MCP catalog is served over stdio, sharing a file system with its caller (core 12.2.2).
    pub stdio: bool,
}

impl Catalog {
    /// An empty catalog of `tool` at `tool_version`; [`Catalog::insert`] adds its documents.
    pub fn new(tool: impl Into<String>, tool_version: impl Into<String>) -> Catalog {
        Catalog {
            tool: tool.into(),
            tool_version: tool_version.into(),
            ..Catalog::default()
        }
    }

    /// Adds the `data` of one `schema` answer by its `kind`: a tree (not a search answer, which carries `query`), a
    /// group, an operation, a `schemas` document, or a registry. A document of the same kind and id replaces the one
    /// held; another kind is ignored.
    pub fn insert(&mut self, data: Value) {
        let id = data["operation"].as_str().unwrap_or_default().to_string();
        match data["kind"].as_str() {
            Some("tree") if data.get("query").is_none() => self.tree = data,
            Some("group") => {
                self.groups.insert(id, data);
            }
            Some("operation") => {
                self.operations.insert(id, data);
            }
            Some("schemas") => {
                self.schemas.insert(id, data);
            }
            Some("errors") => self.errors = list(&data["errors"]).to_vec(),
            Some("warnings") => self.warnings = list(&data["warnings"]).to_vec(),
            _ => {}
        }
    }

    /// The catalog of the `schema` answer envelopes `answers` (`{ok, data, meta}`): the tool and its version from their
    /// `meta`, each `data` [inserted](Catalog::insert).
    pub fn from_answers<'a>(answers: impl IntoIterator<Item = &'a Value>) -> Catalog {
        let mut catalog = Catalog::default();
        for answer in answers {
            if !answer["data"].is_object() {
                continue;
            }
            if let Some(tool) = answer["meta"]["tool"].as_str() {
                catalog.tool = tool.to_string();
            }
            if let Some(version) = answer["meta"]["toolVersion"].as_str() {
                catalog.tool_version = version.to_string();
            }
            catalog.insert(answer["data"].clone());
        }
        catalog
    }

    /// The binding the tree declares.
    pub fn binding(&self) -> &str {
        self.tree["binding"].as_str().unwrap_or_default()
    }

    /// The level the tree declares.
    pub fn level(&self) -> &str {
        self.tree["level"].as_str().unwrap_or_default()
    }

    /// The entries of the tree, groups included, in its order.
    pub fn entries(&self) -> &[Value] {
        list(&self.tree["operations"])
    }

    /// The ids of the tree entries one word below the group `parent` (the root entries when `parent` is empty),
    /// operations and groups, in tree order.
    pub fn children_of(&self, parent: &str) -> Vec<&str> {
        self.entries()
            .iter()
            .filter_map(|entry| entry["operation"].as_str())
            .filter(|id| {
                let word = if parent.is_empty() {
                    Some(*id)
                } else {
                    id.strip_prefix(parent)
                        .and_then(|rest| rest.strip_prefix('_'))
                };
                word.is_some_and(|word| !word.is_empty() && !word.contains('_'))
            })
            .collect()
    }

    /// The ids valid at the position the id `named` is at (core 4.1.2, `expected` of `OPERATION_NOT_FOUND`): the direct
    /// children of the deepest group that is a proper prefix of `named`, else the root entries.
    pub fn expected_at(&self, named: &str) -> Vec<&str> {
        let words: Vec<&str> = named.split('_').collect();
        let group = (1..words.len())
            .rev()
            .map(|count| words[..count].join("_"))
            .find(|prefix| self.groups.contains_key(prefix))
            .unwrap_or_default();
        self.children_of(&group)
    }

    /// The operation ids of the tree in its order, groups left out.
    pub fn operation_ids(&self) -> Vec<&str> {
        self.entries()
            .iter()
            .filter(|entry| entry["kind"] != json!("group"))
            .filter_map(|entry| entry["operation"].as_str())
            .collect()
    }

    /// The operation document of `id`.
    pub fn operation(&self, id: &str) -> Option<&Value> {
        self.operations.get(id)
    }

    /// The `meta.schemaVersion` of an answer of `operation` (core 5.8): the contract minor for `schema`, else the
    /// `schemaVersion` of the operation's first non-batch output (`1.0` when it has none or the operation is unknown, as
    /// before an operation resolves). What the request would have produced, so a failure before the operation ran carries
    /// it too.
    pub fn schema_version(&self, operation: &str) -> &str {
        if operation == "schema" {
            return CONTRACT_VERSION;
        }
        self.operation(operation)
            .and_then(|document| {
                list(&document["outputs"])
                    .iter()
                    .find(|output| output["batch"] != json!(true))
            })
            .and_then(|output| output["schemaVersion"].as_str())
            .unwrap_or("1.0")
    }

    /// The error registry's row of `code`.
    pub fn error_entry(&self, code: &str) -> Option<&Value> {
        self.errors
            .iter()
            .find(|entry| entry["code"] == json!(code))
    }

    /// An operation's full argument set (Annex S2): its own argument objects; the shared and reserved arguments it names,
    /// as the tree and core 4.3.1 define them; and `fields` when an output declares `fields` and the operation does not.
    pub fn full_arguments(&self, operation: &Value) -> Vec<Value> {
        let shared = list(&self.tree["arguments"]);
        let mut out: Vec<Value> = Vec::new();
        for argument in list(&operation["arguments"]) {
            match argument {
                Value::Object(_) => out.push(argument.clone()),
                Value::String(name) => {
                    if let Some(found) = shared.iter().find(|shared| name_of(shared) == name) {
                        out.push(found.clone());
                    } else if let Some(reserved) = reserved_argument(name) {
                        out.push(reserved.to_value());
                    }
                }
                _ => {}
            }
        }
        let fields_declared = list(&operation["outputs"])
            .iter()
            .any(|output| output.get("fields").is_some());
        if fields_declared && !out.iter().any(|argument| name_of(argument) == "fields") {
            if let Some(fields) = reserved_argument("fields") {
                out.push(fields.to_value());
            }
        }
        out
    }

    /// The `Input` schema of an operation, derived from its full argument set.
    pub fn input_schema(&self, operation: &Value) -> Value {
        derive_input(&self.full_arguments(operation))
    }

    /// Whether an operation takes a `path` argument.
    fn has_path_argument(&self, operation: &Value) -> bool {
        self.full_arguments(operation)
            .iter()
            .any(|argument| value_type_of(argument) == "path")
    }

    /// The catalog `binding` serves, from this CLI catalog (core 12.2.2, Annex S2 rule 17): on HTTP, and on MCP unless
    /// it runs over `stdio`, no operation with a `path` argument; off the CLI, no argument's `cli`, no `input.batch` or
    /// `input.maxItems`, and no batch or artifact output, with the `schemas` each answer holds cut to what the outputs
    /// left reach (and `Input`). Groups with no operation left are left out. Nothing else filters a catalog.
    pub fn project(&self, binding: Binding, stdio: bool) -> Catalog {
        let keep_path = binding == Binding::Cli || (binding == Binding::Mcp && stdio);
        let mut operations = BTreeMap::new();
        let mut schemas = BTreeMap::new();
        for id in self.operation_ids() {
            let Some(operation) = self.operations.get(id) else {
                continue;
            };
            if !keep_path && self.has_path_argument(operation) {
                continue;
            }
            let projected = if binding == Binding::Cli {
                operation.clone()
            } else {
                project_operation(operation)
            };
            if let Some(answer) = self.schemas.get(id) {
                let mut answer = answer.clone();
                if let Some(all) = answer.get_mut("schemas").and_then(Value::as_object_mut) {
                    let keep = reach(all, &output_refs(&projected));
                    all.retain(|name, _| name == "Input" || keep.contains(name));
                }
                schemas.insert(id.to_string(), answer);
            }
            operations.insert(id.to_string(), projected);
        }
        let has_operation_under = |group: &str| {
            operations
                .keys()
                .any(|id| id.starts_with(&format!("{group}_")))
        };
        let keep_entry = |entry: &Value| {
            let id = entry["operation"].as_str().unwrap_or_default();
            if entry["kind"] == json!("group") {
                has_operation_under(id)
            } else {
                operations.contains_key(id)
            }
        };
        let mut tree = self.tree.clone();
        tree["binding"] = json!(binding.as_str());
        if let Some(entries) = tree.get_mut("operations").and_then(Value::as_array_mut) {
            entries.retain(|entry| keep_entry(entry));
        }
        if binding != Binding::Cli {
            if let Some(arguments) = tree.get_mut("arguments").and_then(Value::as_array_mut) {
                for argument in arguments.iter_mut() {
                    *argument = without(argument, &["cli"]);
                }
            }
        }
        let mut groups = BTreeMap::new();
        for (id, group) in &self.groups {
            if !has_operation_under(id) {
                continue;
            }
            let mut group = group.clone();
            if let Some(entries) = group.get_mut("operations").and_then(Value::as_array_mut) {
                entries.retain(|entry| keep_entry(entry));
            }
            groups.insert(id.clone(), group);
        }
        Catalog {
            tool: self.tool.clone(),
            tool_version: self.tool_version.clone(),
            tree,
            groups,
            operations,
            schemas,
            errors: self.errors.clone(),
            warnings: self.warnings.clone(),
            stdio,
        }
    }

    /// What the `schema` operation answers for `arguments` (core 12.1): the `data` of its answer, or the code it refuses
    /// with when they name nothing the catalog has (`INPUT_INVALID` for an unknown error or warning code and for `schemas`
    /// of a group, `OPERATION_NOT_FOUND` for an unknown id).
    pub fn schema_answer(&self, arguments: &Map<String, Value>) -> Result<Value, &'static str> {
        // a selector at `false` is absent (core 4.2: the default of a boolean)
        let has = |name: &str| {
            arguments
                .get(name)
                .is_some_and(|value| *value != Value::Bool(false))
        };
        if has("errors") {
            return Ok(json!({"kind": "errors", "errors": self.errors}));
        }
        if has("warnings") {
            return Ok(json!({"kind": "warnings", "warnings": self.warnings}));
        }
        if has("error") {
            return self
                .errors
                .iter()
                .find(|entry| entry["code"] == arguments["error"])
                .map(|entry| json!({"kind": "error", "error": entry}))
                .ok_or("INPUT_INVALID");
        }
        if has("warning") {
            return self
                .warnings
                .iter()
                .find(|entry| entry["code"] == arguments["warning"])
                .map(|entry| json!({"kind": "warning", "warning": entry}))
                .ok_or("INPUT_INVALID");
        }
        if has("operation") {
            let id = match &arguments["operation"] {
                Value::String(id) => id.clone(),
                other => other.to_string(),
            };
            if arguments.get("schemas") == Some(&json!(true)) {
                return match self.schemas.get(&id) {
                    Some(answer) => Ok(answer.clone()),
                    None if self.groups.contains_key(&id) => Err("INPUT_INVALID"),
                    None => Err("OPERATION_NOT_FOUND"),
                };
            }
            return self
                .operations
                .get(&id)
                .or_else(|| self.groups.get(&id))
                .cloned()
                .ok_or("OPERATION_NOT_FOUND");
        }
        Ok(self.tree.clone())
    }

    /// The HTTP statuses an operation's failures map to (HTTP binding 5.2.1, Table T3): those of its declared codes and
    /// its implied ones, the CLI-only `INPUT_CONFLICT` and `BATCH_INCOMPLETE` excepted, and `415` (every operation route
    /// answers a body that is not `application/json` so, before it resolves), ascending.
    pub fn failure_statuses(&self, operation: &Value) -> Vec<u16> {
        let arguments = self.full_arguments(operation);
        let declared = list(&operation["errors"]).iter().filter_map(Value::as_str);
        let implied = implied_codes(operation, &arguments)
            .into_iter()
            .filter(|code| !matches!(*code, "INPUT_CONFLICT" | "BATCH_INCOMPLETE"));
        let mut statuses: BTreeSet<u16> = declared.chain(implied).map(http_status).collect();
        statuses.insert(HttpFraming::UnsupportedMediaType.status());
        statuses.into_iter().collect()
    }

    /// The OpenAPI 3.1 document of this (HTTP) catalog (HTTP binding 5.2.1): `info` naming `schema` (and `skills_show` at
    /// L2), one `post` per operation in catalog order with its `Input` as the request body, a success response (`202` for
    /// `async`, `text/event-stream` with `x-atip-stream` for a stream) and one failure response per status its codes map
    /// to; `components.schemas` holding `FailureEnvelope` and each operation's schemas as `<operation>.<Name>`.
    pub fn openapi(&self) -> Value {
        let mut paths = Map::new();
        let mut components = Map::new();
        components.insert(
            "FailureEnvelope".into(),
            json!({"type": "object", "required": ["ok", "error", "meta"],
                "properties": {"ok": {"const": false}, "error": error_fragment(), "meta": meta_fragment()}}),
        );
        for id in self.operation_ids() {
            let (Some(operation), Some(answer)) = (self.operations.get(id), self.schemas.get(id))
            else {
                continue;
            };
            let target = |name: &str| format!("#/components/schemas/{id}.{name}");
            for (name, schema) in surface_schemas(operation, answer, &target) {
                components.insert(format!("{id}.{name}"), schema);
            }
            let stream = list(&operation["outputs"])
                .iter()
                .find(|output| output["kind"] == json!("stream"));
            let ok = http_success(operation.get("async").is_some());
            let description = status_description(ok).unwrap_or_default();
            let mut responses = Map::new();
            let success = match stream {
                Some(stream) => {
                    json!({"description": description, "content": {"text/event-stream": {
                    "schema": {"type": "string"},
                    "x-atip-stream": {
                        "eventRef": target(name_of_ref(stream["eventRef"].as_str().unwrap_or_default())),
                        "schemaRef": target(name_of_ref(stream["schemaRef"].as_str().unwrap_or_default())),
                    }}}})
                }
                None => json!({"description": description, "content": {"application/json": {
                    "schema": {"type": "object", "required": ["ok", "data", "meta"],
                        "properties": {"ok": {"const": true}, "data": data_schema(operation, &target),
                            "meta": meta_fragment()}}}}}),
            };
            responses.insert(ok.to_string(), success);
            for status in self.failure_statuses(operation) {
                responses.insert(
                    status.to_string(),
                    json!({"description": status_description(status).unwrap_or_default(),
                        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/FailureEnvelope"}}}}),
                );
            }
            let mut post = Map::new();
            post.insert("operationId".into(), json!(id));
            post.insert("summary".into(), operation["summary"].clone());
            if let Some(note) = operation.get("effectNote") {
                post.insert("description".into(), note.clone());
            }
            post.insert("x-atip-effect".into(), operation["effect"].clone());
            if let Some(idempotency) = operation.get("idempotency") {
                post.insert("x-atip-idempotency".into(), idempotency.clone());
            }
            post.insert(
                "requestBody".into(),
                json!({"required": true, "content": {"application/json": {"schema": answer["schemas"]["Input"]}}}),
            );
            post.insert("responses".into(), Value::Object(responses));
            paths.insert(crate::id::route("", id), json!({ "post": post }));
        }
        let guide = if self.level() == "L2" {
            "; the guide is the operation skills_show"
        } else {
            ""
        };
        json!({
            "openapi": "3.1.1",
            "info": {
                "title": self.tool,
                "version": self.tool_version,
                "description": format!("{} over HTTP: every operation is a POST with a JSON body. The operation schema describes every operation, argument and error{guide}.", self.tool),
                "x-atip": {"contract": CONTRACT, "contractVersion": CONTRACT_VERSION, "level": self.level()},
            },
            "paths": paths,
            "components": {"schemas": components},
        })
    }
}

/// The members every `error` has, as the derived surfaces state them.
pub fn error_fragment() -> Value {
    json!({"type": "object", "required": ["code", "message", "retryable", "refused"],
        "properties": {"code": {"type": "string"}, "message": {"type": "string"}, "retryable": {"type": "boolean"},
            "refused": {"type": "boolean"}}})
}

/// The members every `meta` has, as the derived surfaces state them.
pub fn meta_fragment() -> Value {
    json!({"type": "object", "required": ["contract", "contractVersion", "schemaVersion", "tool", "toolVersion"],
        "properties": {"contract": {"const": CONTRACT}, "contractVersion": {"type": "string"},
            "schemaVersion": {"type": "string"}, "tool": {"type": "string"}, "toolVersion": {"type": "string"}}})
}

/// The schema of a cut node's resolution (Annex F5): through `$ref` (`#/schemas/<Name>`) and a `null`-admitting
/// two-branch `anyOf` to the object or array schema; `None` when it resolves to nothing.
pub fn cut_node<'s>(schemas: &'s Map<String, Value>, node: Option<&'s Value>) -> Option<&'s Value> {
    let mut current = node?;
    for _ in 0..50 {
        let object = current.as_object()?;
        if let Some(reference) = object.get("$ref").and_then(Value::as_str) {
            current = schemas.get(name_of_ref(reference))?;
        } else if let Some(branches) =
            object
                .get("anyOf")
                .and_then(Value::as_array)
                .filter(|branches| {
                    branches.len() == 2
                        && branches
                            .iter()
                            .any(|branch| branch["type"] == json!("null"))
                })
        {
            current = branches
                .iter()
                .find(|branch| branch["type"] != json!("null"))?;
        } else {
            return Some(current);
        }
    }
    None
}

/// One segment of a field path (Annex F1): the member, and whether `[]` follows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathSegment {
    pub key: String,
    /// `[]` follows: the member is an array whose elements the path goes into.
    pub array: bool,
    /// The member is written in brackets (`["display-name"]`).
    pub bracket: bool,
}

/// The segments of a field path (Annex F1), or `None` when it is not one.
pub fn path_segments(path: &str) -> Option<Vec<PathSegment>> {
    let mut out = Vec::new();
    let mut rest = path;
    while !rest.is_empty() {
        let (key, bracket, after) = if let Some(inner) = rest.strip_prefix("[\"") {
            let mut key = String::new();
            let mut chars = inner.char_indices();
            let end = loop {
                let (at, c) = chars.next()?;
                match c {
                    '"' => break at,
                    '\\' => {
                        let (_, escaped) = chars.next()?;
                        if escaped != '"' && escaped != '\\' {
                            return None;
                        }
                        key.push(escaped);
                    }
                    '\0' => return None,
                    c => key.push(c),
                }
            };
            let after = inner[end + 1..].strip_prefix(']')?;
            (key, true, after)
        } else {
            let dotted = rest.strip_prefix('.');
            if dotted.is_some() == out.is_empty() {
                return None;
            }
            let body = dotted.unwrap_or(rest);
            let end = body
                .char_indices()
                .find(|&(at, c)| {
                    !(c.is_ascii_alphabetic() || c == '_' || (at > 0 && c.is_ascii_digit()))
                })
                .map_or(body.len(), |(at, _)| at);
            if end == 0 {
                return None;
            }
            (body[..end].to_string(), false, &body[end..])
        };
        let (array, after) = match after.strip_prefix("[]") {
            Some(after) => (true, after),
            None => (false, after),
        };
        out.push(PathSegment {
            key,
            array,
            bracket,
        });
        rest = after;
    }
    Some(out)
}

/// The output schemas of an operation with `required` removed from every object cut node at and below the records of
/// an output that declares `fields` (Annex F5): what a projected `data` validates against.
pub fn relaxed_schemas(operation: &Value, answer: &Value) -> Map<String, Value> {
    let mut schemas = answer["schemas"].as_object().cloned().unwrap_or_default();
    for output in list(&operation["outputs"]) {
        let Some(fields) = output["fields"].as_object() else {
            continue;
        };
        // The cut nodes are found on the schemas as declared, then relaxed one by one by their location.
        let mut targets: Vec<Location> = Vec::new();
        {
            let declared = &schemas;
            let root = name_of_ref(output["schemaRef"].as_str().unwrap_or_default());
            let mut current = cut_location(declared, declared.get(root), Location::named(root));
            for token in pointer_tokens(
                fields
                    .get("records")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            )
            .unwrap_or_default()
            {
                current = current.and_then(|(_, location)| {
                    let node = location.resolve(declared)?;
                    let child = node.get("properties")?.get(&token)?;
                    cut_location(
                        declared,
                        Some(child),
                        location.child(&["properties", &token]),
                    )
                });
            }
            if let Some((node, location)) = &current {
                if node["type"] == json!("array") {
                    current = cut_location(declared, node.get("items"), location.child(&["items"]));
                }
            }
            let Some((_, record)) = current else {
                continue;
            };
            targets.push(record.clone());
            let paths = ["paths", "keep", "default"]
                .into_iter()
                .flat_map(|key| fields.get(key).map_or(&[][..], list))
                .filter_map(Value::as_str);
            for path in paths {
                let mut at = Some(record.clone());
                for segment in path_segments(path).unwrap_or_default() {
                    let Some(location) = at.take() else {
                        break;
                    };
                    let Some(node) = location.resolve(declared) else {
                        break;
                    };
                    let declared_member = node
                        .get("properties")
                        .and_then(Value::as_object)
                        .is_some_and(|properties| properties.contains_key(&segment.key));
                    let next = if declared_member {
                        cut_location(
                            declared,
                            node["properties"].get(&segment.key),
                            location.child(&["properties", &segment.key]),
                        )
                    } else if node
                        .get("additionalProperties")
                        .is_some_and(Value::is_object)
                    {
                        cut_location(
                            declared,
                            node.get("additionalProperties"),
                            location.child(&["additionalProperties"]),
                        )
                    } else {
                        None
                    };
                    let Some((node, location)) = next else {
                        break;
                    };
                    targets.push(location.clone());
                    at = Some(location.clone());
                    if segment.array {
                        let items =
                            cut_location(declared, node.get("items"), location.child(&["items"]));
                        if let Some((_, items)) = &items {
                            targets.push(items.clone());
                        }
                        at = items.map(|(_, location)| location);
                    }
                }
            }
        }
        for target in targets {
            if let Some(node) = target.resolve_mut(&mut schemas) {
                if node["type"] != json!("array") {
                    if let Some(object) = node.as_object_mut() {
                        object.remove("required");
                    }
                }
            }
        }
    }
    schemas
}

/// Where a schema node lives in an operation's `schemas`: a named schema and the path of member names inside it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Location {
    name: String,
    path: Vec<String>,
}

impl Location {
    fn named(name: &str) -> Location {
        Location {
            name: name.to_string(),
            path: Vec::new(),
        }
    }

    fn child(&self, keys: &[&str]) -> Location {
        let mut path = self.path.clone();
        path.extend(keys.iter().map(|key| (*key).to_string()));
        Location {
            name: self.name.clone(),
            path,
        }
    }

    fn resolve<'s>(&self, schemas: &'s Map<String, Value>) -> Option<&'s Value> {
        self.path
            .iter()
            .try_fold(schemas.get(&self.name)?, |node, key| {
                if node.is_array() {
                    node.get(key.parse::<usize>().ok()?)
                } else {
                    node.get(key.as_str())
                }
            })
    }

    fn resolve_mut<'s>(&self, schemas: &'s mut Map<String, Value>) -> Option<&'s mut Value> {
        let mut node = schemas.get_mut(&self.name)?;
        for key in &self.path {
            node = if node.is_array() {
                node.get_mut(key.parse::<usize>().ok()?)?
            } else {
                node.get_mut(key.as_str())?
            };
        }
        Some(node)
    }
}

/// [`cut_node`] that also says where the node it resolves to lives, starting from `node` at `location`.
fn cut_location<'s>(
    schemas: &'s Map<String, Value>,
    node: Option<&'s Value>,
    location: Location,
) -> Option<(&'s Value, Location)> {
    let mut current = node?;
    let mut location = location;
    for _ in 0..50 {
        let object = current.as_object()?;
        if let Some(reference) = object.get("$ref").and_then(Value::as_str) {
            let name = name_of_ref(reference);
            current = schemas.get(name)?;
            location = Location::named(name);
        } else if let Some((index, branch)) = object
            .get("anyOf")
            .and_then(Value::as_array)
            .filter(|branches| {
                branches.len() == 2
                    && branches
                        .iter()
                        .any(|branch| branch["type"] == json!("null"))
            })
            .and_then(|branches| {
                branches
                    .iter()
                    .enumerate()
                    .find(|(_, branch)| branch["type"] != json!("null"))
            })
        {
            location = location.child(&["anyOf", &index.to_string()]);
            current = branch;
        } else {
            return Some((current, location));
        }
    }
    None
}

/// The schemas of an operation as a derived surface carries them (core 12.6, Annex F5): cut nodes relaxed,
/// `#/schemas/X` rewritten by `target`, `Input` left out.
pub fn surface_schemas(
    operation: &Value,
    answer: &Value,
    target: &dyn Fn(&str) -> String,
) -> Map<String, Value> {
    relaxed_schemas(operation, answer)
        .into_iter()
        .filter(|(name, _)| name != "Input")
        .map(|(name, mut schema)| {
            walk_schemas_mut(&mut schema, &mut |node| {
                if let Some(Value::String(reference)) = node.get_mut("$ref") {
                    if let Some(name) = reference.strip_prefix("#/schemas/") {
                        *reference = target(name);
                    }
                }
            });
            (name, schema)
        })
        .collect()
}

/// The schema of a success's `data`: the one report output's, or a `oneOf` of them.
fn data_schema(operation: &Value, target: &dyn Fn(&str) -> String) -> Value {
    let refs: Vec<Value> = data_refs(operation)
        .into_iter()
        .map(|name| json!({ "$ref": target(name) }))
        .collect();
    match <[Value; 1]>::try_from(refs) {
        Ok([one]) => one,
        Err(refs) => json!({ "oneOf": refs }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_input_of_an_argument_set_follows_core_4_2_2() {
        let arguments = [
            json!({"name": "team", "required": true, "help": "The team"}),
            json!({"name": "limit", "valueType": "integer", "default": 50, "domain": {"minimum": 1}, "help": "At most"}),
            json!({"name": "tag", "required": true, "repeatable": true, "domain": {"pattern": "^[a-z]+$"}, "help": "A tag"}),
            json!({"name": "role", "valueType": "enum", "possibleValues": ["owner", "member"], "help": "A role"}),
            reserved_argument("fields").expect("reserved").to_value(),
        ];
        assert_eq!(
            derive_input(&arguments),
            json!({"type": "object", "additionalProperties": false, "properties": {
                "team": {"type": "string", "description": "The team"},
                "limit": {"type": "integer", "minimum": 1, "maximum": SAFE_INTEGER, "description": "At most", "default": 50},
                "tag": {"type": "array", "items": {"type": "string", "pattern": "^[a-z]+$"}, "minItems": 1, "description": "A tag"},
                "role": {"type": "string", "enum": ["owner", "member"], "description": "A role"},
                "fields": {"type": "array", "items": {"type": "string"}}},
                "required": ["team", "tag"]})
        );
    }

    #[test]
    fn a_field_path_reads_as_segments() {
        let segments = path_segments(r#"owners[].email"#).expect("a path");
        assert_eq!(segments.len(), 2);
        assert!(segments[0].array && segments[0].key == "owners");
        let bracketed = path_segments(r#"["display-name"]"#).expect("a path");
        assert!(bracketed[0].bracket && bracketed[0].key == "display-name");
        assert!(path_segments(".name").is_none());
        assert!(path_segments("a..b").is_none());
        assert!(path_segments("1a").is_none());
        assert_eq!(
            path_segments(r#"a["b\"c"]"#).expect("a path")[1].key,
            "b\"c"
        );
    }
}
