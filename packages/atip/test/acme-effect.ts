/**
 * The reference tool `acme` of examples/README.md with every input and output in Effect Schema (D51): the same world,
 * errors, handlers and tool options as the zod acme of `acme.ts` (`acme-common.ts`), so every recorded exchange of
 * examples is what this one answers too. The output schemas say what `acme-schemas.ts` says as far as Effect Schema
 * can: where it cannot (a `not`, a structural `enum`, a JSON Schema written another way), the schema below says the
 * nearest thing and the test of the published schemas lists the difference.
 */
import { Effect, Schema } from "effect";
import { defineOperation, type IdempotencyStore, report, stream, type Tool } from "../src/index.ts";
import { jsonArgument, pathArgument, reserved, sharedArgument } from "../src/effect.ts";
import { type AcmeWorld, acmeOperations, acmeTool, DAY, FIELDS, KEBAB_NAME, newWorld, ONE_LINE, reservedTags } from "./acme-common.ts";

const team = sharedArgument("team", Schema.String.annotate({ description: "The team", cli: { short: "t" } }));

/** A count: an integer of at least 0. */
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

// ---------------------------------------------------------------------------------------------------- outputs

const Profile = Schema.Struct({
  name: Schema.String,
  email: Schema.String,
  timezone: Schema.Literals(["UTC", "Asia/Seoul", "Europe/Berlin"]),
}).annotate({ identifier: "Profile" });

const Owner = Schema.Struct({ name: Schema.String, email: Schema.String }).annotate({ identifier: "Owner" });

const memberFields = {
  id: Schema.Int,
  name: Schema.String,
  profile: Schema.NullOr(Profile),
  tags: Schema.Array(Schema.String),
  owners: Schema.Array(Owner),
};

/** member_list's row: every kind of member a projection meets (Annex F). */
const ListedMember = Schema.Struct({
  ...memberFields,
  badge: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("gold") }),
      Schema.Struct({ kind: Schema.Literal("silver"), since: Schema.Literal(2024) }),
    ]).annotate({ description: "A structural enum on a member kept whole: allowed, since it is not a cut node (Annex F5)." }),
  ),
  note: Schema.optionalKey(
    Schema.Json.annotate({
      description:
        "Free-form note; never a whole Profile. Not a cut node, so projection leaves its schema, and the shared Profile it names, unchanged.",
    }),
  ),
  "display-name": Schema.optionalKey(
    Schema.String.annotate({
      description: 'The name shown in the directory; its key is not an identifier, so its field path is ["display-name"].',
    }),
  ),
  attributes: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite, Schema.Boolean])).annotate({
      description: "Free-form directory attributes: a map, so each key is selectable (Annex F3).",
    }),
  ),
  labels: Schema.optionalKey(
    Schema.Array(Schema.Record(Schema.String, Schema.String)).annotate({
      description: "Label sets, one map per source: an array of maps, so keys are selected through labels[] (Annex F3).",
    }),
  ),
  settings: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description: "A map written with an empty properties member, as some schema generators emit it.",
    }),
  ),
}).annotate({ identifier: "MemberRow", description: "One member." });

const ShownMember = Schema.Struct(memberFields).annotate({ identifier: "MemberRow", description: "One member." });

const ExportRow = Schema.Struct({ id: Schema.Int, name: Schema.String, email: Schema.String }).annotate({ identifier: "ExportRow" });
const ExportPage = Schema.Struct({ items: Schema.Array(ExportRow), total: Count }).annotate({ identifier: "ExportPage" });
const ExportReport = Schema.Struct({ items: ExportPage }).annotate({ identifier: "ExportReport" });

const RosterRow = Schema.Struct({ id: Schema.Int, name: Schema.String, email: Schema.String }).annotate({ identifier: "RosterRow" });

const Outputs = {
  BuildResult: Schema.Struct({ artifacts: Count }),
  BuildEvent: Schema.Struct({ step: Schema.String, status: Schema.Literals(["started", "done"]) }),
  DeployHistoryReport: Schema.Struct({
    deployments: Schema.Array(
      Schema.Struct({ id: Schema.String, environment: Schema.String, state: Schema.Literals(["succeeded", "failed", "running"]) }),
    ),
  }),
  DeployAccepted: Schema.Struct({
    deployment: Schema.String.annotate({ description: "The identifier to follow with deploy_status" }),
    environment: Schema.String,
    state: Schema.Literal("accepted").annotate({ description: "Accepted, not done" }),
  }),
  DeployStatus: Schema.Struct({
    deployment: Schema.String,
    environment: Schema.String,
    state: Schema.Literals(["accepted", "running", "done", "failed", "cancelled"]),
  }),
  FilterTestReport: Schema.Struct({ matched: Count }),
  LintReport: Schema.Struct({
    files: Schema.Array(Schema.Struct({ path: Schema.String, problems: Count })),
    clean: Schema.Boolean,
  }),
  ExportResult: Schema.NullOr(ExportReport).annotate({ description: "null when the team has not been exported yet." }),
  MemberFindReport: Schema.Struct({ members: Schema.Array(Schema.Struct({ id: Schema.Int, name: Schema.String })) }),
  MemberListReport: Schema.Struct({ team: Schema.String, members: Schema.Array(ListedMember) }),
  PurgeReport: Schema.Struct({
    team: Schema.String,
    before: Schema.String,
    committed: Schema.Boolean,
    planDigest: Schema.optionalKey(Schema.String.annotate({ description: "Present on a preview: the digest to commit with" })),
    effects: Schema.Array(
      Schema.Struct({ action: Schema.Literals(["delete", "append"]), target: Schema.String, detail: Schema.String }),
    ),
    deleted: Schema.optionalKey(Count.annotate({ description: "Present after a commit" })),
  }),
  RosterReport: Schema.Struct({ "member/list": Schema.Array(RosterRow) }),
  MemberSelectReport: Schema.Struct({
    members: Schema.Array(
      Schema.Struct({
        id: Schema.Int,
        name: Schema.String,
        tags: Schema.Array(Schema.String),
        role: Schema.Literals(["owner", "maintainer", "member"]),
      }),
    ),
  }),
  MemberShowReport: Schema.Struct({ member: ShownMember }),
  MemberTagReport: Schema.Struct({ number: Schema.Int, tags: Schema.Array(Schema.String), unchanged: Schema.Boolean }),
  BatchMemberTagReport: Schema.Record(Schema.String, Schema.Json).annotate({
    description: "Deliberately permissive: the batch report schema applies whatever this says.",
  }),
  PageLabels: Schema.Struct({
    page: Schema.String,
    labels: Schema.Array(Schema.String),
    changed: Schema.Boolean.annotate({ description: "false when every label was there already and nothing was written" }),
  }),
};

// ---------------------------------------------------------------------------------------------------- operations

const operations = (world: AcmeWorld) => {
  const O = acmeOperations(world);
  return [
    defineOperation(
      {
        ...O.build.spec,
        input: Schema.Struct({
          quiet: Schema.optionalKey(Schema.Boolean).annotate({ description: "Print no step events, only the result" }),
          verbose: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))
            .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0)))
            .annotate({ description: "Print more detail per step: 1 adds timings, 2 adds commands (at most 2)", cli: { short: "v", count: true } }),
        }),
        outputs: [stream("BuildResult", Outputs.BuildResult, "BuildEvent", Outputs.BuildEvent)],
      },
      O.build.handler,
    ),
    defineOperation(
      {
        ...O.deploy_history.spec,
        input: Schema.Struct({
          group: Schema.String.annotate({
            description: "The deployment group: a named set of environments, unrelated to member groups",
            cli: { valueName: "DEPLOY_GROUP" },
          }),
        }),
        outputs: [report("DeployHistoryReport", Outputs.DeployHistoryReport)],
      },
      O.deploy_history.handler,
    ),
    defineOperation(
      {
        ...O.deploy_start.spec,
        input: Schema.Struct({
          environment: Schema.String.check(Schema.isPattern(KEBAB_NAME)).annotate({
            description: "The environment to deploy to (staging, production)",
            cli: { position: 0 },
          }),
          idempotencyKey: reserved.idempotencyKey,
        }),
        outputs: [report("DeployAccepted", Outputs.DeployAccepted)],
      },
      O.deploy_start.handler,
    ),
    defineOperation(
      {
        ...O.deploy_status.spec,
        input: Schema.Struct({
          deployment: Schema.String.annotate({ description: "The deployment, as deploy_start reported it", cli: { position: 0 } }),
          wait: reserved.wait,
          timeout: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("10m"))).annotate({
            description: "How long wait holds the request (90s, 10m, 1h30m)",
            cli: { valueName: "DURATION" },
          }),
        }),
        outputs: [report("DeployStatus", Outputs.DeployStatus)],
      },
      O.deploy_status.handler,
    ),
    defineOperation(
      {
        ...O.filter_test.spec,
        input: Schema.Struct({
          filter: jsonArgument({ type: ["object", "boolean"] }).annotate({
            description: "The filter: an object of field conditions, or true/false",
            cli: { position: 0, valueName: "FILTER_JSON" },
          }),
          scope: Schema.optionalKey(
            jsonArgument({ properties: { $ref: { type: "string" } }, description: 'A member reference may be given as {"$ref": "<member>"}.' }),
          ).annotate({
            description: 'Restrict the count to members matching this JSON value; {"$ref": "<member>"} names one member',
            cli: { valueName: "JSON" },
          }),
          weight: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: -1e20, maximum: 1e20 }))).annotate({
            description: "Weigh each match by this factor; any number up to 1e20 in magnitude",
          }),
        }),
        outputs: [report("FilterTestReport", Outputs.FilterTestReport)],
      },
      O.filter_test.handler,
    ),
    defineOperation(
      {
        ...O.lint.spec,
        input: Schema.Struct({
          file: Schema.Array(pathArgument())
            .pipe(Schema.withDecodingDefaultKey(Effect.succeed(["acme.yaml"])))
            .annotate({ description: "The files to check (default: acme.yaml)", cli: { position: 0, variadic: true } }),
        }),
        outputs: [report("LintReport", Outputs.LintReport)],
      },
      O.lint.handler,
    ),
    defineOperation(
      {
        ...O.member_export.spec,
        input: Schema.Struct({ team }),
        outputs: [report("ExportResult", Outputs.ExportResult, { fields: FIELDS.member_export })],
      },
      O.member_export.handler,
    ),
    defineOperation(
      {
        ...O.member_find.spec,
        input: Schema.Struct({
          team,
          name: Schema.String.check(Schema.isMaxLength(100), Schema.isPattern(ONE_LINE)).annotate({
            description: "The display name: one line, without leading or trailing white space",
          }),
        }),
        outputs: [report("MemberFindReport", Outputs.MemberFindReport)],
      },
      O.member_find.handler,
    ),
    defineOperation(
      {
        ...O.member_list.spec,
        input: Schema.Struct({
          team,
          limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
            .pipe(Schema.withDecodingDefaultKey(Effect.succeed(50)))
            .annotate({ description: "Return at most this many members", cli: { valueName: "N" } }),
          cursor: reserved.cursor,
          all: reserved.all,
        }),
        outputs: [report("MemberListReport", Outputs.MemberListReport, { fields: FIELDS.member_list })],
      },
      O.member_list.handler,
    ),
    defineOperation(
      {
        ...O.member_purge.spec,
        input: Schema.Struct({
          team,
          before: Schema.String.check(Schema.isPattern(DAY)).annotate({
            description: "Delete records dated before this day (YYYY-MM-DD)",
            cli: { valueName: "DATE" },
          }),
          commit: reserved.commit,
          planDigest: reserved.planDigest,
        }),
        outputs: [report("PurgeReport", Outputs.PurgeReport)],
      },
      O.member_purge.handler,
    ),
    defineOperation(
      {
        ...O.member_roster.spec,
        input: Schema.Struct({ team }),
        outputs: [report("RosterReport", Outputs.RosterReport, { fields: FIELDS.member_roster })],
      },
      O.member_roster.handler,
    ),
    defineOperation(
      {
        ...O.member_select.spec,
        input: Schema.Struct({
          team,
          tag: Schema.Array(Schema.String.check(Schema.isPattern(KEBAB_NAME))).annotate({
            description: "A tag the member carries; repeat it or give a comma-separated list",
            cli: { commaList: true },
          }),
          role: Schema.optionalKey(Schema.Array(Schema.Literals(["owner", "maintainer", "member"]))).annotate({
            description: "A role the member holds, any of them; repeat it or give a comma-separated list",
            cli: { commaList: true },
          }),
          group: Schema.optionalKey(Schema.String).annotate({
            description: "Only the members of this member group (a set of members within the team)",
            cli: { valueName: "MEMBER_GROUP" },
          }),
        }),
        outputs: [report("MemberSelectReport", Outputs.MemberSelectReport)],
      },
      O.member_select.handler,
    ),
    defineOperation(
      {
        ...O.member_show.spec,
        input: Schema.Struct({ number: Schema.Int.annotate({ description: "The member's number", cli: { position: 0 } }) }),
        outputs: [report("MemberShowReport", Outputs.MemberShowReport)],
      },
      O.member_show.handler,
    ),
    defineOperation(
      {
        ...O.member_tag.spec,
        input: Schema.Struct({
          number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({ description: "The member's number", cli: { position: 0 } }),
          tag: Schema.String.check(Schema.isPattern(KEBAB_NAME)).annotate({ description: "The tag to add" }),
          by: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(254))).annotate({
            format: "email",
            description: "Who adds the tag, an email address (recorded, not checked)",
            cli: { valueName: "EMAIL" },
          }),
        }),
        validators: [reservedTags],
        outputs: [report("MemberTagReport", Outputs.MemberTagReport)],
        batch: { name: "BatchMemberTagReport", schema: Outputs.BatchMemberTagReport, when: "the CLI input is an array", maxItems: 100 },
      },
      O.member_tag.handler,
    ),
    defineOperation(
      {
        ...O.page_label.spec,
        input: Schema.Struct({
          page: Schema.String.annotate({ description: "The page, by its slug (getting-started)", cli: { position: 0 } }),
          label: Schema.Array(Schema.String).annotate({
            description: "A label, lowercase group:value (topic:setup, status:draft); repeat it for several labels",
          }),
          reason: Schema.optionalKey(Schema.String).annotate({ description: "Why, one sentence (kept in the history)", cli: { valueName: "TEXT" } }),
          dryRun: reserved.dryRun,
        }),
        outputs: [report("PageLabels", Outputs.PageLabels)],
      },
      O.page_label.handler,
    ),
  ];
};

/** `acme` with Effect Schema inputs and outputs, a fresh world and idempotency store. */
export const acmeEffect = (world: AcmeWorld = newWorld(), idempotency?: IdempotencyStore): Tool => acmeTool(operations(world), idempotency);
