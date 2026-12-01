/**
 * The reference tool `acme` of examples/README.md with zod inputs and the JSON Schema outputs of `acme-schemas.ts`.
 * Everything else (the world, errors, handlers, tool options) is `acme-common.ts`, shared with the Effect Schema acme
 * of `acme-effect.ts`; everything a binding or the core adds (meta, steps, hints, projection, codes, statuses) comes
 * from the package.
 */
import { z } from "zod";
import { defineOperation, type IdempotencyStore, report, stream, type Tool } from "../src/index.ts";
import { jsonArgument, pathArgument, reserved, sharedArgument } from "../src/zod.ts";
import { type AcmeWorld, acmeOperations, acmeTool, DAY, FIELDS, KEBAB_NAME, newWorld, ONE_LINE, reservedTags } from "./acme-common.ts";
import { acmeSchemas as S } from "./acme-schemas.ts";

export { type AcmeWorld, newWorld } from "./acme-common.ts";

const team = sharedArgument("team", z.string().meta({ description: "The team", cli: { short: "t" } }));

const operations = (world: AcmeWorld) => {
  const O = acmeOperations(world);
  return [
    defineOperation(
      {
        ...O.build.spec,
        input: z.object({
          quiet: z.boolean().optional().describe("Print no step events, only the result"),
          verbose: z
            .int()
            .min(0)
            .max(2)
            .default(0)
            .meta({ description: "Print more detail per step: 1 adds timings, 2 adds commands (at most 2)", cli: { short: "v", count: true } }),
        }),
        outputs: [stream("BuildResult", S.build?.BuildResult ?? {}, "BuildEvent", S.build?.BuildEvent ?? {})],
      },
      O.build.handler,
    ),
    defineOperation(
      {
        ...O.deploy_history.spec,
        input: z.object({
          group: z.string().meta({
            description: "The deployment group: a named set of environments, unrelated to member groups",
            cli: { valueName: "DEPLOY_GROUP" },
          }),
        }),
        outputs: [report("DeployHistoryReport", S.deploy_history?.DeployHistoryReport ?? {})],
      },
      O.deploy_history.handler,
    ),
    defineOperation(
      {
        ...O.deploy_start.spec,
        input: z.object({
          environment: z
            .string()
            .regex(KEBAB_NAME)
            .meta({ description: "The environment to deploy to (staging, production)", cli: { position: 0 } }),
          idempotencyKey: reserved.idempotencyKey,
        }),
        outputs: [report("DeployAccepted", S.deploy_start?.DeployAccepted ?? {})],
      },
      O.deploy_start.handler,
    ),
    defineOperation(
      {
        ...O.deploy_status.spec,
        input: z.object({
          deployment: z.string().meta({ description: "The deployment, as deploy_start reported it", cli: { position: 0 } }),
          wait: reserved.wait,
          timeout: z.string().default("10m").meta({ description: "How long wait holds the request (90s, 10m, 1h30m)", cli: { valueName: "DURATION" } }),
        }),
        outputs: [report("DeployStatus", S.deploy_status?.DeployStatus ?? {})],
      },
      O.deploy_status.handler,
    ),
    defineOperation(
      {
        ...O.filter_test.spec,
        input: z.object({
          filter: jsonArgument({ type: ["object", "boolean"] }).meta({
            description: "The filter: an object of field conditions, or true/false",
            cli: { position: 0, valueName: "FILTER_JSON" },
          }),
          scope: jsonArgument({ properties: { $ref: { type: "string" } }, description: 'A member reference may be given as {"$ref": "<member>"}.' })
            .optional()
            .meta({
              description: 'Restrict the count to members matching this JSON value; {"$ref": "<member>"} names one member',
              cli: { valueName: "JSON" },
            }),
          weight: z.number().min(-1e20).max(1e20).optional().describe("Weigh each match by this factor; any number up to 1e20 in magnitude"),
        }),
        outputs: [report("FilterTestReport", S.filter_test?.FilterTestReport ?? {})],
      },
      O.filter_test.handler,
    ),
    defineOperation(
      {
        ...O.lint.spec,
        input: z.object({
          file: z
            .array(pathArgument())
            .default(["acme.yaml"])
            .meta({ description: "The files to check (default: acme.yaml)", cli: { position: 0, variadic: true } }),
        }),
        outputs: [report("LintReport", S.lint?.LintReport ?? {})],
      },
      O.lint.handler,
    ),
    defineOperation(
      {
        ...O.member_export.spec,
        input: z.object({ team }),
        outputs: [report("ExportResult", S.member_export?.ExportResult ?? {}, { fields: FIELDS.member_export })],
        schemas: S.member_export ?? {},
      },
      O.member_export.handler,
    ),
    defineOperation(
      {
        ...O.member_find.spec,
        input: z.object({
          team,
          name: z.string().max(100).regex(ONE_LINE).describe("The display name: one line, without leading or trailing white space"),
        }),
        outputs: [report("MemberFindReport", S.member_find?.MemberFindReport ?? {})],
      },
      O.member_find.handler,
    ),
    defineOperation(
      {
        ...O.member_list.spec,
        input: z.object({
          team,
          limit: z.int().min(1).default(50).meta({ description: "Return at most this many members", cli: { valueName: "N" } }),
          cursor: reserved.cursor,
          all: reserved.all,
        }),
        outputs: [report("MemberListReport", S.member_list?.MemberListReport ?? {}, { fields: FIELDS.member_list })],
        schemas: S.member_list ?? {},
      },
      O.member_list.handler,
    ),
    defineOperation(
      {
        ...O.member_purge.spec,
        input: z.object({
          team,
          before: z.string().regex(DAY).meta({ description: "Delete records dated before this day (YYYY-MM-DD)", cli: { valueName: "DATE" } }),
          commit: reserved.commit,
          planDigest: reserved.planDigest,
        }),
        outputs: [report("PurgeReport", S.member_purge?.PurgeReport ?? {})],
      },
      O.member_purge.handler,
    ),
    defineOperation(
      {
        ...O.member_roster.spec,
        input: z.object({ team }),
        outputs: [report("RosterReport", S.member_roster?.RosterReport ?? {}, { fields: FIELDS.member_roster })],
        schemas: S.member_roster ?? {},
      },
      O.member_roster.handler,
    ),
    defineOperation(
      {
        ...O.member_select.spec,
        input: z.object({
          team,
          tag: z
            .array(z.string().regex(KEBAB_NAME))
            .meta({ description: "A tag the member carries; repeat it or give a comma-separated list", cli: { commaList: true } }),
          role: z
            .array(z.enum(["owner", "maintainer", "member"]))
            .optional()
            .meta({ description: "A role the member holds, any of them; repeat it or give a comma-separated list", cli: { commaList: true } }),
          group: z
            .string()
            .optional()
            .meta({ description: "Only the members of this member group (a set of members within the team)", cli: { valueName: "MEMBER_GROUP" } }),
        }),
        outputs: [report("MemberSelectReport", S.member_select?.MemberSelectReport ?? {})],
      },
      O.member_select.handler,
    ),
    defineOperation(
      {
        ...O.member_show.spec,
        input: z.object({ number: z.int().meta({ description: "The member's number", cli: { position: 0 } }) }),
        outputs: [report("MemberShowReport", S.member_show?.MemberShowReport ?? {})],
        schemas: S.member_show ?? {},
      },
      O.member_show.handler,
    ),
    defineOperation(
      {
        ...O.member_tag.spec,
        input: z.object({
          number: z.int().min(1).meta({ description: "The member's number", cli: { position: 0 } }),
          tag: z.string().regex(KEBAB_NAME).describe("The tag to add"),
          by: z
            .string()
            .max(254)
            .meta({ format: "email", description: "Who adds the tag, an email address (recorded, not checked)", cli: { valueName: "EMAIL" } })
            .optional(),
        }),
        validators: [reservedTags],
        outputs: [report("MemberTagReport", S.member_tag?.MemberTagReport ?? {})],
        batch: { name: "BatchMemberTagReport", schema: S.member_tag?.BatchMemberTagReport ?? {}, when: "the CLI input is an array", maxItems: 100 },
      },
      O.member_tag.handler,
    ),
    defineOperation(
      {
        ...O.page_label.spec,
        input: z.object({
          page: z.string().meta({ description: "The page, by its slug (getting-started)", cli: { position: 0 } }),
          label: z.array(z.string()).describe("A label, lowercase group:value (topic:setup, status:draft); repeat it for several labels"),
          reason: z.string().optional().meta({ description: "Why, one sentence (kept in the history)", cli: { valueName: "TEXT" } }),
          dryRun: reserved.dryRun,
        }),
        outputs: [report("PageLabels", S.page_label?.PageLabels ?? {})],
      },
      O.page_label.handler,
    ),
  ];
};

/** `acme` with zod inputs, a fresh world and idempotency store, as each recorded session of examples starts. */
export const acme = (world: AcmeWorld = newWorld(), idempotency?: IdempotencyStore): Tool => acmeTool(operations(world), idempotency);
