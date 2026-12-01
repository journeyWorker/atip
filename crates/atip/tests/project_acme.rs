//! The reference tool `acme` (`examples/README.md`) as a tool would write it for the crate: a clap tree, plus one table
//! of what clap does not say, keyed by operation id. The projection of the two must be the catalog of `examples/core`:
//! the tree, every group, every operation and every `schemas` answer, and a `Catalog` built from it must serve and derive
//! what one loaded from the example files does.
//!
//! `schema` and `skills show` come from the crate (`schema_command`, `skills_command`): the table has no row for them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use clap::{value_parser, Arg, ArgAction, Command};
use serde_json::{json, Map, Value};

use atip::doc::{Binding, Fields, Idempotency, Level, Validator, ValueType};
use atip::project::{point_help_at_schema, schema_command, skills_command};
use atip::{ArgRow, Catalog, CodeInfo, Condition, Op, Table};

// ---------------------------------------------------------------- the clap tree

/// `--team`/`-t`: the one argument several operations share.
fn team() -> Arg {
    Arg::new("team")
        .long("team")
        .short('t')
        .required(true)
        .help("The team")
}

/// `--fields`: a control argument the operations whose output declares `fields` accept; clap splits nothing, the runtime
/// splits outside bracketed keys.
fn fields() -> Arg {
    Arg::new("fields")
        .long("fields")
        .action(ArgAction::Append)
        .help("The field paths to keep")
}

fn flag(name: &'static str, help: &'static str) -> Arg {
    Arg::new(name)
        .long(name.replace('_', "-"))
        .action(ArgAction::SetTrue)
        .help(help)
}

fn acme_command() -> Command {
    let member = Command::new("member")
        .about("Team members: export, find, list, purge, roster, select, show, tag")
        .subcommand(
            Command::new("export")
                .about("Export a team's members in the directory's paged envelope (records at /items/items)")
                .arg(team())
                .arg(fields()),
        )
        .subcommand(
            Command::new("find")
                .about("Find the members of a team by display name")
                .arg(team())
                .arg(
                    Arg::new("name")
                        .long("name")
                        .required(true)
                        .help("The display name: one line, without leading or trailing white space"),
                ),
        )
        .subcommand(
            Command::new("list")
                .about("List the members of a team, a page at a time")
                .arg(team())
                .arg(
                    Arg::new("limit")
                        .long("limit")
                        .value_name("N")
                        .value_parser(value_parser!(u64).range(1..))
                        .default_value("50")
                        .conflicts_with("all")
                        .help("Return at most this many members"),
                )
                .arg(Arg::new("cursor").long("cursor").help("Where the last page ended"))
                .arg(flag("all", "Every member, in one answer"))
                .arg(fields()),
        )
        .subcommand(
            Command::new("purge")
                .about("Delete the member records of a team older than a date, after a preview")
                .arg(team())
                .arg(
                    Arg::new("before")
                        .long("before")
                        .required(true)
                        .value_name("DATE")
                        .help("Delete records dated before this day (YYYY-MM-DD)"),
                )
                .arg(flag("commit", "Carry out the previewed deletion"))
                .arg(
                    Arg::new("plan_digest")
                        .long("plan-digest")
                        .value_name("PLAN_DIGEST")
                        .help("The digest of the previewed plan"),
                ),
        )
        .subcommand(
            Command::new("roster")
                .about("Print a team's roster as published to the directory (records under the key member/list)")
                .arg(team())
                .arg(fields()),
        )
        .subcommand(
            Command::new("select")
                .about("List the members of a team that carry every given tag and hold one of the given roles")
                .arg(team())
                .arg(
                    Arg::new("tag")
                        .long("tag")
                        .required(true)
                        .action(ArgAction::Append)
                        .value_delimiter(',')
                        .help("A tag the member carries; repeat it or give a comma-separated list"),
                )
                .arg(
                    Arg::new("role")
                        .long("role")
                        .value_parser(["owner", "maintainer", "member"])
                        .action(ArgAction::Append)
                        .value_delimiter(',')
                        .help("A role the member holds, any of them; repeat it or give a comma-separated list"),
                )
                .arg(
                    Arg::new("group")
                        .long("group")
                        .value_name("MEMBER_GROUP")
                        .help("Only the members of this member group (a set of members within the team)"),
                ),
        )
        .subcommand(
            Command::new("show")
                .about("Show one member by number")
                .arg(
                    Arg::new("number")
                        .required(true)
                        .value_parser(value_parser!(i64))
                        .help("The member's number"),
                ),
        )
        .subcommand(
            Command::new("tag")
                .about("Add a tag to a member")
                .arg(
                    Arg::new("number")
                        .required(true)
                        .value_parser(value_parser!(u64).range(1..))
                        .help("The member's number"),
                )
                .arg(Arg::new("tag").long("tag").required(true).help("The tag to add"))
                .arg(
                    Arg::new("by")
                        .long("by")
                        .value_name("EMAIL")
                        .help("Who adds the tag, an email address (recorded, not checked)"),
                ),
        );
    let deploy = Command::new("deploy")
        .about("Deployments: history, start, status")
        .subcommand(
            Command::new("history")
                .about("List the past deployments to the environments of a deployment group")
                .arg(
                    Arg::new("group")
                        .long("group")
                        .required(true)
                        .value_name("DEPLOY_GROUP")
                        .help("The deployment group: a named set of environments, unrelated to member groups"),
                ),
        )
        .subcommand(
            Command::new("start")
                .about("Start deploying the project to an environment; the deployment runs on a worker and is followed with deploy_status")
                .arg(
                    Arg::new("environment")
                        .required(true)
                        .help("The environment to deploy to (staging, production)"),
                )
                .arg(
                    Arg::new("idempotency_key")
                        .long("idempotency-key")
                        .value_name("IDEMPOTENCY_KEY")
                        .help("Makes a retry return the deployment the first call started"),
                ),
        )
        .subcommand(
            Command::new("status")
                .about("Show a deployment's state, or wait until it ends")
                .arg(
                    Arg::new("deployment")
                        .required(true)
                        .help("The deployment, as deploy_start reported it"),
                )
                .arg(flag("wait", "Wait until the deployment ends"))
                .arg(
                    Arg::new("timeout")
                        .long("timeout")
                        .value_name("DURATION")
                        .default_value("10m")
                        .help("How long wait holds the request (90s, 10m, 1h30m)"),
                ),
        );
    Command::new("acme")
        .arg(
            Arg::new("json")
                .long("json")
                .global(true)
                .action(ArgAction::SetTrue)
                .help("Print the answer as one JSON document"),
        )
        .arg(
            Arg::new("input")
                .long("input")
                .global(true)
                .value_name("JSON|FILE|-")
                .help("The input document"),
        )
        .subcommand(
            Command::new("build")
                .about("Build the project, streaming one event per step")
                .arg(flag("quiet", "Print no step events, only the result"))
                .arg(
                    Arg::new("verbose")
                        .long("verbose")
                        .short('v')
                        .action(ArgAction::Count)
                        .help("Print more detail per step: 1 adds timings, 2 adds commands (at most 2)"),
                ),
        )
        .subcommand(deploy)
        .subcommand(
            Command::new("filter")
                .about("Member filters: test")
                .subcommand(
                    Command::new("test")
                        .about("Count the members a JSON filter matches (true matches everyone, false no one)")
                        .arg(
                            Arg::new("filter")
                                .required(true)
                                .value_name("FILTER_JSON")
                                .help("The filter: an object of field conditions, or true/false"),
                        )
                        .arg(
                            Arg::new("scope")
                                .long("scope")
                                .value_name("JSON")
                                .help("Restrict the count to members matching this JSON value; {\"$ref\": \"<member>\"} names one member"),
                        )
                        .arg(
                            Arg::new("weight")
                                .long("weight")
                                .value_parser(value_parser!(f64))
                                .help("Weigh each match by this factor; any number up to 1e20 in magnitude"),
                        ),
                ),
        )
        .subcommand(
            Command::new("lint")
                .about("Check project files for problems; with no file, the project file acme.yaml")
                .arg(
                    Arg::new("file")
                        .num_args(1..)
                        .value_parser(value_parser!(PathBuf))
                        .default_value("acme.yaml")
                        .help("The files to check (default: acme.yaml)"),
                ),
        )
        .subcommand(member)
        .subcommand(
            Command::new("page")
                .about("Wiki pages: label")
                .subcommand(
                    Command::new("label")
                        .about("Add labels to a wiki page, recording each change in the page's label history")
                        .arg(
                            Arg::new("page")
                                .required(true)
                                .help("The page, by its slug (getting-started)"),
                        )
                        .arg(
                            Arg::new("label")
                                .long("label")
                                .required(true)
                                .action(ArgAction::Append)
                                .help("A label, lowercase group:value (topic:setup, status:draft); repeat it for several labels"),
                        )
                        .arg(
                            Arg::new("reason")
                                .long("reason")
                                .value_name("TEXT")
                                .help("Why, one sentence (kept in the history)"),
                        )
                        .arg(flag("dry_run", "Check everything and change nothing")),
                ),
        )
        .subcommand(schema_command())
        .subcommand(skills_command())
}

// -------------------------------------------------------------------- the table

fn strings<const N: usize>(items: [&str; N]) -> Vec<String> {
    items.iter().map(|item| (*item).to_string()).collect()
}

fn schema(text: &str) -> Value {
    serde_json::from_str(text).expect("a JSON Schema")
}

/// Schemas that several operations' outputs reach and that read alike: the table holds them once.
const SHARED_SCHEMAS: &[(&str, &str)] = &[
    (
        "Owner",
        r##"{"type":"object","required":["name","email"],"properties":{"name":{"type":"string"},"email":{"type":"string"}},"additionalProperties":false}"##,
    ),
    (
        "Profile",
        r##"{"type":"object","required":["name","email","timezone"],"properties":{"name":{"type":"string"},"email":{"type":"string"},"timezone":{"enum":["UTC","Asia/Seoul","Europe/Berlin"]}},"additionalProperties":false}"##,
    ),
];

/// The schemas one operation's outputs reach that are its own: `(operation, name, schema)`.
const OWN_SCHEMAS: &[(&str, &str, &str)] = &[
    (
        "build",
        "BuildEvent",
        r##"{"type":"object","required":["step","status"],"properties":{"step":{"type":"string"},"status":{"enum":["started","done"]}},"additionalProperties":false}"##,
    ),
    (
        "build",
        "BuildResult",
        r##"{"type":"object","required":["artifacts"],"properties":{"artifacts":{"type":"integer","minimum":0}},"additionalProperties":false}"##,
    ),
    (
        "deploy_history",
        "DeployHistoryReport",
        r##"{"type":"object","required":["deployments"],"properties":{"deployments":{"type":"array","items":{"type":"object","required":["id","environment","state"],"properties":{"id":{"type":"string"},"environment":{"type":"string"},"state":{"enum":["succeeded","failed","running"]}},"additionalProperties":false}}},"additionalProperties":false}"##,
    ),
    (
        "deploy_start",
        "DeployAccepted",
        r##"{"type":"object","required":["deployment","environment","state"],"additionalProperties":false,"properties":{"deployment":{"type":"string","description":"The identifier to follow with deploy_status"},"environment":{"type":"string"},"state":{"const":"accepted","description":"Accepted, not done"}}}"##,
    ),
    (
        "deploy_status",
        "DeployStatus",
        r##"{"type":"object","required":["deployment","environment","state"],"additionalProperties":false,"properties":{"deployment":{"type":"string"},"environment":{"type":"string"},"state":{"enum":["accepted","running","done","failed","cancelled"]}}}"##,
    ),
    (
        "filter_test",
        "FilterTestReport",
        r##"{"type":"object","required":["matched"],"properties":{"matched":{"type":"integer","minimum":0}},"additionalProperties":false}"##,
    ),
    (
        "lint",
        "LintReport",
        r##"{"type":"object","required":["files","clean"],"properties":{"files":{"type":"array","items":{"type":"object","required":["path","problems"],"properties":{"path":{"type":"string"},"problems":{"type":"integer","minimum":0}},"additionalProperties":false}},"clean":{"type":"boolean"}},"additionalProperties":false}"##,
    ),
    (
        "member_export",
        "ExportPage",
        r##"{"type":"object","required":["items","total"],"properties":{"items":{"type":"array","items":{"$ref":"#/schemas/ExportRow"}},"total":{"type":"integer","minimum":0}},"additionalProperties":false}"##,
    ),
    (
        "member_export",
        "ExportReport",
        r##"{"type":"object","required":["items"],"properties":{"items":{"$ref":"#/schemas/ExportPage"}},"additionalProperties":false}"##,
    ),
    (
        "member_export",
        "ExportResult",
        r##"{"description":"null when the team has not been exported yet.","anyOf":[{"$ref":"#/schemas/ExportReport"},{"type":"null"}]}"##,
    ),
    (
        "member_export",
        "ExportRow",
        r##"{"type":"object","required":["id","name","email"],"properties":{"id":{"type":"integer"},"name":{"type":"string"},"email":{"type":"string"}},"additionalProperties":false}"##,
    ),
    (
        "member_find",
        "MemberFindReport",
        r##"{"type":"object","required":["members"],"properties":{"members":{"type":"array","items":{"type":"object","required":["id","name"],"properties":{"id":{"type":"integer"},"name":{"type":"string"}},"additionalProperties":false}}},"additionalProperties":false}"##,
    ),
    (
        "member_list",
        "MemberListReport",
        r##"{"type":"object","required":["team","members"],"properties":{"team":{"type":"string"},"members":{"type":"array","items":{"$ref":"#/schemas/MemberRow"}}},"additionalProperties":false}"##,
    ),
    (
        "member_list",
        "MemberRow",
        r##"{"type":"object","description":"One member.","required":["id","name","profile","tags","owners"],"properties":{"id":{"type":"integer"},"name":{"type":"string"},"profile":{"anyOf":[{"$ref":"#/schemas/Profile"},{"type":"null"}]},"tags":{"type":"array","items":{"type":"string"}},"owners":{"type":"array","items":{"$ref":"#/schemas/Owner"}},"badge":{"description":"A structural enum on a member kept whole: allowed, since it is not a cut node (Annex F5).","enum":[{"kind":"gold"},{"kind":"silver","since":2024}]},"note":{"description":"Free-form note; never a whole Profile. Not a cut node, so projection leaves its schema, and the shared Profile it names, unchanged.","not":{"$ref":"#/schemas/Profile"}},"display-name":{"type":"string","description":"The name shown in the directory; its key is not an identifier, so its field path is [\"display-name\"]."},"attributes":{"description":"Free-form directory attributes: a map, so each key is selectable (Annex F3).","type":"object","additionalProperties":{"type":["string","number","boolean"]}},"labels":{"description":"Label sets, one map per source: an array of maps, so keys are selected through labels[] (Annex F3).","type":"array","items":{"type":"object","additionalProperties":{"type":"string"}}},"settings":{"description":"A map written with an empty properties member, as some schema generators emit it.","type":"object","properties":{},"additionalProperties":true}},"additionalProperties":false}"##,
    ),
    (
        "member_purge",
        "PurgeReport",
        r##"{"type":"object","required":["team","before","committed","effects"],"additionalProperties":false,"properties":{"team":{"type":"string"},"before":{"type":"string"},"committed":{"type":"boolean"},"planDigest":{"type":"string","description":"Present on a preview: the digest to commit with"},"effects":{"type":"array","items":{"type":"object","required":["action","target","detail"],"additionalProperties":false,"properties":{"action":{"enum":["delete","append"]},"target":{"type":"string"},"detail":{"type":"string"}}}},"deleted":{"type":"integer","minimum":0,"description":"Present after a commit"}}}"##,
    ),
    (
        "member_roster",
        "RosterReport",
        r##"{"type":"object","required":["member/list"],"properties":{"member/list":{"type":"array","items":{"$ref":"#/schemas/RosterRow"}}},"additionalProperties":false}"##,
    ),
    (
        "member_roster",
        "RosterRow",
        r##"{"type":"object","required":["id","name","email"],"properties":{"id":{"type":"integer"},"name":{"type":"string"},"email":{"type":"string"}},"additionalProperties":false}"##,
    ),
    (
        "member_select",
        "MemberSelectReport",
        r##"{"type":"object","required":["members"],"properties":{"members":{"type":"array","items":{"type":"object","required":["id","name","tags","role"],"properties":{"id":{"type":"integer"},"name":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}},"role":{"enum":["owner","maintainer","member"]}},"additionalProperties":false}}},"additionalProperties":false}"##,
    ),
    (
        "member_show",
        "MemberRow",
        r##"{"type":"object","description":"One member.","required":["id","name","profile","tags","owners"],"properties":{"id":{"type":"integer"},"name":{"type":"string"},"profile":{"anyOf":[{"$ref":"#/schemas/Profile"},{"type":"null"}]},"tags":{"type":"array","items":{"type":"string"}},"owners":{"type":"array","items":{"$ref":"#/schemas/Owner"}}},"additionalProperties":false}"##,
    ),
    (
        "member_show",
        "MemberShowReport",
        r##"{"type":"object","required":["member"],"properties":{"member":{"$ref":"#/schemas/MemberRow"}},"additionalProperties":false}"##,
    ),
    (
        "member_tag",
        "BatchMemberTagReport",
        r##"{"type":"object","description":"Deliberately permissive: the batch report schema applies whatever this says."}"##,
    ),
    (
        "member_tag",
        "MemberTagReport",
        r##"{"type":"object","required":["number","tags","unchanged"],"properties":{"number":{"type":"integer"},"tags":{"type":"array","items":{"type":"string"}},"unchanged":{"type":"boolean"}},"additionalProperties":false}"##,
    ),
    (
        "page_label",
        "PageLabels",
        r##"{"type":"object","required":["page","labels","changed"],"additionalProperties":false,"properties":{"page":{"type":"string"},"labels":{"type":"array","items":{"type":"string"}},"changed":{"type":"boolean","description":"false when every label was there already and nothing was written"}}}"##,
    ),
];

/// The schemas of `operation` that are its own.
fn own_schemas(operation: &str) -> Map<String, Value> {
    OWN_SCHEMAS
        .iter()
        .filter(|(op, _, _)| *op == operation)
        .map(|(_, name, text)| ((*name).to_string(), schema(text)))
        .collect()
}

/// The registry's own codes: the core codes are the tool's rows too, and are left to the checker's tests.
fn registry() -> Vec<CodeInfo> {
    const ROWS: &[CodeInfo] = &[
        CodeInfo::of(
            "BUILD_FAILED",
            Condition::Failed,
            "The build ran and failed",
            "Read the stream's last event",
            &[],
        ),
        CodeInfo::of(
            "DEPLOYMENT_DENIED",
            Condition::Denied,
            "The caller may not deploy there",
            "Ask for access",
            &[],
        ),
        CodeInfo::of(
            "DEPLOYMENT_FAILED",
            Condition::Failed,
            "The deployment ended in failure",
            "Read the deployment's report",
            &[],
        ),
        CodeInfo::of(
            "DEPLOYMENT_INCOMPLETE",
            Condition::Incomplete,
            "The deployment stopped part-way",
            "Start it again with the same key",
            &[],
        ),
        CodeInfo::of(
            "DEPLOYMENT_NOT_FOUND",
            Condition::NotFound,
            "No such deployment",
            "List the deployments",
            &[],
        ),
        CodeInfo::of_retryable(
            "DEPLOYMENT_TIMEOUT",
            Condition::Timeout,
            true,
            "The wait ended before the deployment did",
            "Ask again",
            &[],
        ),
        CodeInfo::of(
            "ENVIRONMENT_NOT_FOUND",
            Condition::NotFound,
            "No such environment",
            "Name staging or production",
            &[],
        ),
        CodeInfo::of(
            "FILE_NOT_FOUND",
            Condition::NotFound,
            "No such file",
            "Check the path",
            &[],
        ),
        CodeInfo::of(
            "LINT_FAILED",
            Condition::Failed,
            "The files have problems",
            "Read the report",
            &[],
        ),
        CodeInfo::of(
            "MEMBER_NOT_FOUND",
            Condition::NotFound,
            "No such member",
            "Check the number",
            &[],
        ),
        CodeInfo::of(
            "PAGE_NOT_FOUND",
            Condition::NotFound,
            "No such page",
            "Check the slug",
            &[],
        ),
        CodeInfo::of(
            "RECONCILIATION_REQUIRED",
            Condition::Required,
            "The first request with the key may have started the deployment",
            "Look for it in deploy_history",
            &[],
        ),
        CodeInfo::of(
            "SKILL_NOT_FOUND",
            Condition::NotFound,
            "No such guide",
            "Take a name from `guides`",
            &[],
        ),
        CodeInfo::of(
            "STORE_UNAVAILABLE",
            Condition::Unavailable,
            "The store cannot be reached",
            "Retry",
            &[],
        ),
        CodeInfo::of(
            "TAG_INVALID",
            Condition::Invalid,
            "The tag is reserved",
            "Choose another tag",
            &[],
        ),
        CodeInfo::of(
            "TEAM_NOT_FOUND",
            Condition::NotFound,
            "No such team",
            "Check the team",
            &[],
        ),
    ];
    ROWS.to_vec()
}

fn acme_table() -> Table {
    let mut table = Table::new("acme", "1.0.0", Level::L2)
        .path_shape(["noun", "verb"])
        .share("team")
        .errors(registry())
        .schema_example("member_list")
        .guides("SKILL_NOT_FOUND", "deploy");
    for (name, text) in SHARED_SCHEMAS {
        table = table.schema(*name, schema(text));
    }
    table
        .op(
            "build",
            Op::write(Idempotency::ReplaySafe)
                .errors(["BUILD_FAILED"])
                .stream("BuildResult", "BuildEvent")
                .argument("verbose", ArgRow::new().domain(json!({"maximum": 2})))
                .example(json!({}))
                .example(json!({"verbose": 2}))
                .example(json!({"quiet": true}))
                .schemas(own_schemas("build")),
        )
        .op(
            "deploy_history",
            Op::read()
                .report("DeployHistoryReport")
                .example(json!({"group": "production"}))
                .schemas(own_schemas("deploy_history")),
        )
        .op(
            "deploy_start",
            Op::write(Idempotency::ReplaySafe)
                .note("records one deployment, then queues it on the deploy worker; a repeat with the same idempotencyKey and arguments returns the deployment it started")
                .monitor("deploy_status")
                .errors(["DEPLOYMENT_DENIED", "DEPLOYMENT_INCOMPLETE", "ENVIRONMENT_NOT_FOUND", "RECONCILIATION_REQUIRED"])
                .report("DeployAccepted")
                .argument("environment", ArgRow::new().domain(json!({"pattern": "^[a-z][a-z0-9-]*$"})))
                .example(json!({"environment": "staging"}))
                .example(json!({"environment": "staging", "idempotencyKey": "release-42"}))
                .schemas(own_schemas("deploy_start")),
        )
        .op(
            "deploy_status",
            Op::read()
                .errors(["DEPLOYMENT_NOT_FOUND", "DEPLOYMENT_FAILED", "DEPLOYMENT_INCOMPLETE", "DEPLOYMENT_TIMEOUT"])
                .report("DeployStatus")
                .example(json!({"deployment": "d-7f3a"}))
                .example(json!({"deployment": "d-7f3a", "wait": true, "timeout": "10m"}))
                .schemas(own_schemas("deploy_status")),
        )
        .op(
            "filter_test",
            Op::read()
                .report("FilterTestReport")
                .argument("filter", ArgRow::new().value_type(ValueType::Json).domain(json!({"type": ["object", "boolean"]})))
                .argument("scope", ArgRow::new().value_type(ValueType::Json).domain(json!({"properties": {"$ref": {"type": "string"}}, "description": "A member reference may be given as {\"$ref\": \"<member>\"}."})))
                .argument("weight", ArgRow::new().domain(json!({"minimum": -1e20, "maximum": 1e20})))
                .example(json!({"filter": {"tag": "core"}}))
                .example(json!({"filter": false}))
                .example(json!({"filter": true, "scope": {"a": 1, "b": 2}}))
                .example(json!({"filter": true, "weight": 1}))
                .max_bytes(65536)
                .schemas(own_schemas("filter_test")),
        )
        .op(
            "lint",
            Op::read()
                .errors(["FILE_NOT_FOUND", "LINT_FAILED"])
                .report("LintReport")
                .example(json!({}))
                .example(json!({"file": ["src/a.yaml", "src/b.yaml"]}))
                .max_bytes(65536)
                .schemas(own_schemas("lint")),
        )
        .op(
            "member_export",
            Op::read()
                .errors(["TEAM_NOT_FOUND"])
                .report_with_fields("ExportResult", Fields { records: "/items/items".to_string(), paths: strings(["name", "email"]), keep: strings(["id"]), default: Vec::new() })
                .example(json!({"team": "core"}))
                .example(json!({"team": "core", "fields": ["email"]}))
                .schemas(own_schemas("member_export")),
        )
        .op(
            "member_find",
            Op::read()
                .errors(["TEAM_NOT_FOUND"])
                .report("MemberFindReport")
                .argument("name", ArgRow::new().domain(json!({"maxLength": 100, "pattern": "^\\P{White_Space}([\\P{White_Space}\\p{Zs}\\t]*\\P{White_Space})?$"})))
                .example(json!({"team": "core", "name": "Ada Lovelace"}))
                .example(json!({"team": "core", "name": "Ada"}))
                .schemas(own_schemas("member_find")),
        )
        .op(
            "member_list",
            Op::read()
                .errors(["TEAM_NOT_FOUND"])
                .report_with_fields("MemberListReport", Fields { records: "/members".to_string(), paths: strings(["name", "profile", "profile.name", "profile.email", "profile.timezone", "tags", "owners", "owners[].name", "owners[].email", "badge", "note", "[\"display-name\"]", "attributes", "labels", "labels[]", "settings"]), keep: strings(["id"]), default: strings(["name", "profile.name"]) })
                .example(json!({"team": "core"}))
                .example(json!({"team": "core", "limit": 2, "fields": ["profile.name", "owners[].email"]}))
                .example(json!({"team": "core", "all": true}))
                .schemas(own_schemas("member_list")),
        )
        .op(
            "member_purge",
            Op::destructive(Idempotency::ReplaySafe)
                .note("appends one audit line for a commit; a preview writes nothing")
                .errors(["TEAM_NOT_FOUND"])
                .report("PurgeReport")
                .argument("before", ArgRow::new().domain(json!({"pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"})))
                .example(json!({"team": "core", "before": "2020-01-01"}))
                .schemas(own_schemas("member_purge")),
        )
        .op(
            "member_roster",
            Op::read()
                .errors(["TEAM_NOT_FOUND"])
                .report_with_fields("RosterReport", Fields { records: "/member~1list".to_string(), paths: strings(["name", "email"]), keep: strings(["id"]), default: Vec::new() })
                .example(json!({"team": "core"}))
                .example(json!({"team": "core", "fields": ["email"]}))
                .schemas(own_schemas("member_roster")),
        )
        .op(
            "member_select",
            Op::read()
                .errors(["TEAM_NOT_FOUND"])
                .report("MemberSelectReport")
                .argument("tag", ArgRow::new().domain(json!({"pattern": "^[a-z][a-z0-9-]*$"})))
                .example(json!({"team": "core", "tag": ["lead", "oncall"]}))
                .example(json!({"team": "core", "tag": ["lead"], "group": "platform"}))
                .example(json!({"team": "core", "tag": ["lead", "oncall"], "role": ["owner", "maintainer"]}))
                .max_bytes(65536)
                .schemas(own_schemas("member_select")),
        )
        .op(
            "member_show",
            Op::read()
                .errors(["MEMBER_NOT_FOUND"])
                .report("MemberShowReport")
                .example(json!({"number": 7}))
                .example(json!({"number": 9_007_199_254_740_991_i64}))
                .example(json!({"number": -9_007_199_254_740_991_i64}))
                .schemas(own_schemas("member_show")),
        )
        .op(
            "member_tag",
            Op::write(Idempotency::ReplaySafe)
                .errors(["MEMBER_NOT_FOUND", "TAG_INVALID"])
                .report("MemberTagReport")
                .batch_report("BatchMemberTagReport", "the CLI input is an array")
                .argument("number", ArgRow::new().domain(json!({"minimum": 1})))
                .argument("tag", ArgRow::new().domain(json!({"pattern": "^[a-z][a-z0-9-]*$"})))
                .argument("by", ArgRow::new().domain(json!({"format": "email", "maxLength": 254})))
                .validator(Validator { arguments: strings(["tag"]), code: "TAG_INVALID".to_string(), description: "The tags admin and owner are reserved for the directory and cannot be added by hand. The domain's pattern admits them; this check refuses them.".to_string(), extensions: BTreeMap::new() }, vec![json!({"number": 7, "tag": "admin"})])
                .example(json!({"number": 7, "tag": "core"}))
                .max_bytes(65536)
                .batch(100)
                .schemas(own_schemas("member_tag")),
        )
        .op(
            "page_label",
            Op::write(Idempotency::ReplaySafe)
                .note("appends one entry to the page's label history, none when every label is there already; never rewrites an entry")
                .errors(["PAGE_NOT_FOUND", "STORE_UNAVAILABLE"])
                .report("PageLabels")
                .example(json!({"page": "getting-started", "label": ["topic:setup", "status:draft"], "reason": "First draft of the setup guide"}))
                .example(json!({"page": "getting-started", "label": ["status:draft"]}))
                .max_bytes(1048576)
                .extension("x-acme", json!({"needsLogin": false}))
                .schemas(own_schemas("page_label")),
        )
}

// ------------------------------------------------------------------------ tests

fn core_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/core")
}

/// Every `schema` answer of acme the catalog holds, by file name: not an `invalid/` one, not the search answer.
fn answers() -> BTreeMap<String, Value> {
    std::fs::read_dir(core_dir())
        .expect("examples/core")
        .map(|entry| entry.expect("an entry").path())
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?.to_string();
            (name.starts_with("schema-")
                && name.contains("-acme")
                && name.ends_with(".json")
                && name != "schema-tree-acme.search.json")
                .then(|| {
                    let text = std::fs::read_to_string(&path).expect("readable");
                    (name, serde_json::from_str(&text).expect("JSON"))
                })
        })
        .collect()
}

fn answer<'a>(answers: &'a BTreeMap<String, Value>, file: &str) -> &'a Value {
    &answers
        .get(file)
        .unwrap_or_else(|| panic!("the examples have no {file}"))["data"]
}

#[test]
fn the_projection_of_the_acme_tree_and_table_is_every_schema_answer_of_the_examples() {
    let projection = acme_table()
        .project(&acme_command())
        .expect("acme's tree and table project");
    let answers = answers();
    let mut compared = 1;
    assert_eq!(
        value(&projection.tree),
        *answer(&answers, "schema-tree-acme.json"),
        "tree"
    );
    for group in &projection.groups {
        let file = format!("schema-group-acme.{}.json", group.operation);
        assert_eq!(value(group), *answer(&answers, &file), "{file}");
        compared += 1;
    }
    for operation in &projection.operations {
        let file = format!("schema-operation-acme.{}.json", operation.operation);
        assert_eq!(value(operation), *answer(&answers, &file), "{file}");
        compared += 1;
    }
    for schemas in &projection.schemas {
        let file = format!("schema-schemas-acme.{}.json", schemas.operation);
        assert_eq!(value(schemas), *answer(&answers, &file), "{file}");
        compared += 1;
    }
    let documents = answers
        .keys()
        .filter(|file| {
            ["-tree-", "-group-", "-operation-", "-schemas-"]
                .iter()
                .any(|kind| file.contains(kind))
        })
        .count();
    assert_eq!(
        compared, documents,
        "every tree, group, operation and schemas answer of the examples is projected, and no other"
    );
}

fn value<T: serde::Serialize>(doc: &T) -> Value {
    serde_json::to_value(doc).expect("a document serializes")
}

#[test]
fn the_catalog_serves_the_schema_answers_and_derives_openapi_as_one_loaded_from_the_examples() {
    let projection = acme_table()
        .project(&acme_command())
        .expect("acme's tree and table project");
    let projected = projection.catalog;
    let answers = answers();
    let mut loaded = Catalog::from_answers(answers.values());
    // The examples' registry holds the core codes too; the table above lists the tool's own.
    loaded.errors.clone_from(&projected.errors);
    loaded.warnings.clone_from(&projected.warnings);
    assert_eq!(projected, loaded, "the catalog the tool serves");
    for binding in [Binding::Http, Binding::Mcp] {
        for stdio in [false, true] {
            assert_eq!(
                projected.project(binding, stdio),
                loaded.project(binding, stdio),
                "{binding:?} catalog, stdio {stdio}"
            );
        }
    }
    assert_eq!(
        projected.project(Binding::Http, false).openapi(),
        loaded.project(Binding::Http, false).openapi(),
        "OpenAPI"
    );
    for (file, answer) in &answers {
        let data = &answer["data"];
        let arguments = match data["kind"].as_str() {
            Some("tree") => json!({}),
            Some("group" | "operation") => json!({ "operation": data["operation"] }),
            Some("schemas") => json!({ "operation": data["operation"], "schemas": true }),
            _ => continue,
        };
        assert_eq!(
            projected.schema_answer(arguments.as_object().expect("an object")),
            Ok(data.clone()),
            "the `schema` answer of {file}"
        );
    }
}

#[test]
fn the_first_help_line_of_every_command_names_schema_and_at_l2_skills() {
    let root = point_help_at_schema(acme_command(), "acme", Level::L2);
    for words in [
        &[][..],
        &["member"],
        &["member", "list"],
        &["skills", "show"],
    ] {
        let mut cmd = &root;
        for word in words {
            cmd = cmd.find_subcommand(word).expect("a command");
        }
        let help = cmd.clone().render_help().to_string();
        let first = help.lines().next().expect("a line");
        assert!(
            first.contains("acme schema --json") && first.contains("acme skills show"),
            "{words:?}: {first}"
        );
    }
}
