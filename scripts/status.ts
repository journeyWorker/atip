// The status of this repository, on the shared status schema (scripts/schemas/status.schema.json, owned by effectrum).
//
//   bun scripts/status.ts --write     collect, then render: writes spec/status.json and spec/STATUS.md. Asks canon, so it needs
//                                     `bun x` to reach the pinned canon; it is the only mode that does.
//   bun scripts/status.ts --check     what scripts/validate.sh runs, without canon: spec/status.json validates against the
//                                     vendored schema, a fresh collect (with the canon section the file holds) equals it, and a
//                                     fresh render of it equals spec/STATUS.md
//   bun scripts/status.ts --collect   prints the document that --write would write to spec/status.json
//   bun scripts/status.ts --render    prints the page of spec/status.json (it reads nothing else)
//
// `collect` reads the headers of spec/ATIP-*.md, spec/MINORS.md, the manifests of the Cargo workspace and of the TypeScript
// package, and asks canon for the `canon` section. `render` reads spec/status.json only.
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type JO, type Json, validate } from "./specs.ts"

const repo = join(import.meta.dir, "..")
const statusFile = "spec/status.json"
const pageFile = "spec/STATUS.md"
const schemaFile = "scripts/schemas/status.schema.json"
const schemaSourceFile = "scripts/schemas/status.schema.source"
const minorsFile = "spec/MINORS.md"
const cargoFile = "Cargo.toml"
const npmFile = "packages/atip/package.json"
const generatedBy = { name: "atip-status", version: "1.0.0" }
// The canon this repository is on, and the `statusVersion` of its `canon status --json` that this collector reads.
const canonVersion = "0.49.0"
const canonStatusVersion = 4
const regenerate = "run bun scripts/status.ts --write"

const statuses = ["draft", "candidate", "stable", "deprecated", "withdrawn"] as const
const levels = ["L0", "L1", "L2"] as const
// A part of the specifications is a layer of the page. A specification with `wire: none` is governance, outside the contract: its
// layer has no counts.
const layers = [
  { id: "core", part: "Core" },
  { id: "cli", part: "CLI binding" },
  { id: "http", part: "HTTP binding" },
  { id: "mcp", part: "MCP binding" },
  { id: "governance", part: "Governance" },
] as const

const readingGuide = [
  "- A row is one numbered specification or one published package. The specifications sit under the layer of their part, the packages under **Packages**. The layer summary at the top counts the specifications of each layer: `num/den` is the specifications that have the status or the level, out of those of the layer. Governance holds the specifications outside the `atip/2` contract (`wire: none`) and is not counted.",
  "- A specification's own status (`draft`, `candidate`, `stable`, `deprecated`, `withdrawn`) is the `Status` column. The run state that the shared schema calls `status` is empty for every row: this repository records no verification result per specification or package.",
  "- **Level** is the conformance level of the specification's body; individual rules can name another level. See [Levels](LEVELS.md). **Requirement** says whether a party the specification binds may omit it (`optional`) or not (`mandatory`). **Revision** is the latest revision of the header.",
  "- An open minor closes when all its listed specifications are `candidate` ([D61](../decisions/D61-release-as-draft.md)). Each open minor is counted from [MINORS.md](MINORS.md).",
  "- The packages are the published crates of the Cargo workspace, where `publish` is read through `workspace.package` for a crate that says `publish.workspace = true`, and the npm package. A crate that is not published is left out.",
  "- What changed is read with `git diff <rev> -- spec/status.json`. The history of the specifications is in [CHANGES.md](CHANGES.md) and the decisions are in `decisions/`.",
]

type Level = (typeof levels)[number]
type SpecHeader = {
  id: string
  title: string
  wire: string
  status: (typeof statuses)[number]
  requirement: string
  binds: string[]
  "x-level"?: Level
  revisions: { rev: string }[]
}
type Spec = { file: string; header: SpecHeader; part: string; revision: string }
type Package = { name: string; version: string; dir: string; manifest: string }
type OpenMinor = { wire: string; minor: string; total: number; candidates: number }
type Row = {
  kind: string
  id: string
  title: string
  status: null
  level?: Level
  requirement?: string
  revision?: string
  part?: string
  file?: string
  binds?: string[]
  specStatus?: string
  "x-wire"?: string
  "x-version"?: string
  "x-manifest"?: string
}
type Denominator = { label: string; num: number; den: number; group?: string }
type Layer = { id: string; title: string; denominators: Denominator[]; rows: Row[] }
type OpenRow = { id: string; question: string; answer: string; waitsOn: string; touches: string[] }
type Canon = { version: string; statusVersion: number; subjects: unknown[]; scenarios: Record<string, string>; reviewedScenarios: string[] }
type Status = {
  schemaVersion: 1
  generatedBy: { name: string; version: string }
  inputsDigest: string
  readingGuide: string[]
  canon: Canon
  repository: { layers: Layer[]; open: OpenRow[]; "x-minors": OpenMinor[] }
}

const fail = (message: string): never => {
  throw new Error(message)
}
const read = (file: string) => readFileSync(join(repo, file), "utf8")
const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const row = (cells: readonly (string | number)[]) => `| ${cells.join(" | ")} |`
const table = (head: readonly string[]) => [row(head), row(head.map(() => "---"))]
const cellText = (text: string) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ")

// ---- collect ----

function readSpec(file: string, text: string): Spec {
  const yaml = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1]
  if (yaml === undefined) return fail(`${file}: no YAML front matter`)
  // The checked headers give the wire, but not the binding. Binding specs have a cli-, http- or mcp- slug.
  const header = Bun.YAML.parse(yaml) as SpecHeader
  const binding = /^spec\/ATIP-\d{4}-(cli|http|mcp)-/.exec(file)?.[1]
  const part = header.wire === "none" ? "Governance" : binding === undefined ? "Core" : `${binding.toUpperCase()} binding`
  const revision = header.revisions.at(-1)?.rev ?? fail(`${file}: no revision`)
  return { file, header, part, revision }
}

function readMinors(text: string): OpenMinor[] {
  return text.split(/^## /m).slice(1).map((section) => {
    const heading = /^`([^`]+)`, minor `(\d+\.\d+)`\n/.exec(section)
    if (heading === null) return fail(`${minorsFile}: expected a wire and minor heading`)
    const [, wire = "", minor = ""] = heading
    let total = 0
    let candidates = 0
    for (const [, status] of section.matchAll(/^\| `ATIP-\d{4}` \| [\d.]+ \| (\w+) \|/gm)) {
      total++
      if (status === "candidate") candidates++
    }
    return { wire, minor, total, candidates }
  })
}

type Publish = boolean | string[] | { workspace: true }
type CargoManifest = { workspace?: { members?: string[]; package?: { publish?: Publish } }; package?: { name: string; version?: string | { workspace: true }; publish?: Publish } }

/** The members of the Cargo workspace that are published, and the manifests that were read (the root's and every member's). */
function readCrates(): { packages: Package[]; manifests: string[] } {
  const root = Bun.TOML.parse(read(cargoFile)) as CargoManifest
  const members = root.workspace?.members ?? fail(`${cargoFile}: no [workspace] members`)
  const inherited = root.workspace?.package?.publish
  const packages: Package[] = []
  const manifests = [cargoFile]
  for (const dir of members) {
    if (dir.includes("*")) fail(`${cargoFile}: the member ${dir} is a glob; scripts/status.ts reads the members one by one`)
    const manifest = `${dir}/Cargo.toml`
    manifests.push(manifest)
    const { package: pkg } = Bun.TOML.parse(read(manifest)) as CargoManifest
    if (pkg === undefined) return fail(`${manifest}: no [package]`)
    // `publish` is a bool, a list of registries (empty: not published) or `{ workspace = true }`, which is the workspace's value;
    // a manifest that says nothing is published, as Cargo reads it.
    const own = pkg.publish
    const publish = own !== undefined && typeof own === "object" && !Array.isArray(own) ? inherited : own
    const published = publish === undefined || (Array.isArray(publish) ? publish.length > 0 : publish)
    if (!published) continue
    if (typeof pkg.version !== "string") return fail(`${manifest}: the version of a published crate must be a string`)
    packages.push({ name: pkg.name, version: pkg.version, dir, manifest })
  }
  return { packages, manifests }
}

/** The files `collect` reads, with the files that canon's section depends on: the inputs of `inputsDigest`, in path order. */
function inputFiles(manifests: string[]): string[] {
  const glob = (pattern: string) => [...new Bun.Glob(pattern).scanSync({ cwd: repo, dot: true })]
  const files = new Set([
    ...glob("spec/ATIP-*.md"),
    minorsFile,
    ...manifests,
    npmFile,
    "canon.yaml",
    ".canon/policy.yaml",
    ...glob(".canon/{changes,specs}/**"),
    // The scenario index under ledger/kind=scenario/ is derived from the .feature files and not committed (.gitignore).
    ...glob(".canon/ledger/**").filter((file) => !file.startsWith(".canon/ledger/kind=scenario/")),
  ])
  return [...files].filter((file) => existsSync(join(repo, file))).sort()
}

/** The sha256 of the lines `<sha256 of the file's bytes>  <path>` in path order: the `sha256sum` of the input files, hashed once more. */
function inputsDigest(files: string[]): string {
  return sha256(files.map((file) => `${sha256(readFileSync(join(repo, file)))}  ${file}\n`).join(""))
}

/** The canon section, from the pinned canon. Only a repository without subjects and scenarios is read: atip has none. */
function askCanon(): Canon {
  const run = Bun.spawnSync([process.execPath, "x", `@journeykit/canon@${canonVersion}`, "status", "--json"], { cwd: repo, stdout: "pipe", stderr: "pipe" })
  if (!run.success) return fail(`canon ${canonVersion} status --json failed: ${run.stderr.toString().trim()}`)
  const { data, meta } = JSON.parse(run.stdout.toString()) as { data: { statusVersion: number; canonVersion: string; subjects: unknown[] }; meta: { coverage?: { scenarios?: number } } }
  if (data.canonVersion !== canonVersion) fail(`canon says ${data.canonVersion}; this collector is on canon ${canonVersion}`)
  if (data.statusVersion !== canonStatusVersion) fail(`canon status has statusVersion ${data.statusVersion}; this collector reads ${canonStatusVersion}`)
  const scenarios = meta.coverage?.scenarios
  if (data.subjects.length > 0 || scenarios !== 0) {
    fail(`canon status lists ${data.subjects.length} subjects and ${String(scenarios)} scenarios: scripts/status.ts fills the canon section only while the repository has none; teaching it to read subjects, scenarios and reviews is the change that adds the first`)
  }
  return { version: data.canonVersion, statusVersion: data.statusVersion, subjects: [], scenarios: {}, reviewedScenarios: [] }
}

function specRow({ file, header, part, revision }: Spec): Row {
  const level = header["x-level"]
  return {
    kind: "spec",
    id: header.id,
    title: header.title,
    status: null,
    ...(level === undefined ? {} : { level }),
    requirement: header.requirement,
    revision,
    part,
    file: file.slice("spec/".length),
    binds: header.binds,
    specStatus: header.status,
    "x-wire": header.wire,
  }
}

function denominators(rows: Row[]): Denominator[] {
  const count = (has: (row: Row) => boolean) => rows.filter(has).length
  return [
    ...statuses.map((label) => ({ label, num: count((r) => r.specStatus === label), den: rows.length })),
    ...levels.map((label) => ({ label, num: count((r) => r.level === label), den: rows.length })),
  ]
}

/** The document, from the files and the canon section. `check` passes the section the committed file holds. */
function collect(canon: Canon): Status {
  const specs = [...new Bun.Glob("spec/ATIP-*.md").scanSync({ cwd: repo })].sort().map((file) => readSpec(file, read(file)))
  const { packages: crates, manifests } = readCrates()
  const { name, version } = JSON.parse(read(npmFile)) as { name: string; version: string }
  // The crates by name, then the npm package.
  const packages: Package[] = [...crates.sort((a, b) => a.name.localeCompare(b.name, "en")), { name, version, dir: "packages/atip", manifest: npmFile }]
  const minors = readMinors(read(minorsFile))
  const known = new Set<string>(layers.map(({ part }) => part))
  for (const { file, part } of specs) if (!known.has(part)) fail(`${file}: the part ${part} has no layer`)
  const specLayers = layers.map(({ id, part }): Layer => {
    const rows = specs.filter((spec) => spec.part === part).map(specRow)
    return { id, title: part, denominators: id === "governance" ? [] : denominators(rows), rows }
  })
  const packageLayer: Layer = {
    id: "packages",
    title: "Packages",
    denominators: [],
    rows: packages.map((p) => ({ kind: "package", id: p.dir, title: p.name, status: null, "x-version": p.version, "x-manifest": p.manifest })),
  }
  return {
    schemaVersion: 1,
    generatedBy,
    inputsDigest: inputsDigest(inputFiles(manifests)),
    readingGuide,
    canon,
    repository: { layers: [...specLayers, packageLayer], open: [], "x-minors": minors },
  }
}

// ---- render ----

/** The cells of the layer summary: one column per label, in the order the labels first appear. */
function summary(status: Status): string[] {
  const all = status.repository.layers
  const labels = [...new Set(all.flatMap((layer) => layer.denominators.map(({ label }) => label)))]
  if (labels.length === 0) return []
  const show = (items: Denominator[]) => (items.length === 0 ? "—" : items.map(({ group, num, den }) => `${group === undefined ? "" : `${group} `}${num}/${den}`).join(" · "))
  const out = ["## Layer summary", "", ...table(["Layer", ...labels])]
  for (const layer of all) out.push(row([layer.title, ...labels.map((label) => show(layer.denominators.filter((item) => item.label === label)))]))
  // The total sums the counts of the items with one label (and group) over the layers.
  const total = labels.map((label) => {
    const sums = new Map<string | undefined, Denominator>()
    for (const { denominators } of all) {
      for (const item of denominators.filter((d) => d.label === label)) {
        const sum = sums.get(item.group) ?? { ...item, num: 0, den: 0 }
        sums.set(item.group, { ...sum, num: sum.num + item.num, den: sum.den + item.den })
      }
    }
    return show([...sums.values()])
  })
  out.push(row(["**Total**", ...total]), "")
  return out
}

function render(status: Status): string {
  const { layers: pageLayers, open, "x-minors": minors } = status.repository
  const closure = minors.find(({ wire, minor }) => wire === "atip/2" && minor === "2.0")
  const lead = closure === undefined
    ? (minors.length === 0 ? "No minors are open." : "See [Open minors](#open-minors) for the current revision lists.")
    : `**${closure.candidates} of ${closure.total}** specifications in minor \`2.0\` are \`candidate\`; the minor closes when all are ([D61](../decisions/D61-release-as-draft.md)).`
  const out = [
    "# ATIP status",
    "",
    lead,
    "",
    "Generated from `spec/status.json` by `bun scripts/status.ts --write`. Do not edit by hand.",
    "",
    "## Reading",
    "",
    ...status.readingGuide,
    "",
  ]
  if (open.length > 0) {
    out.push(`## Open questions (${open.length})`, "", ...table(["Id", "Question", "Answer", "Waits on", "Touches"]))
    for (const { id, question, answer, waitsOn, touches } of open) out.push(row([id, cellText(question), cellText(answer), waitsOn, touches.join(", ") || "—"]))
    out.push("")
  }
  out.push(...summary(status))
  for (const layer of pageLayers) {
    out.push(`## ${layer.title}`, "")
    const specs = layer.rows.filter(({ kind }) => kind === "spec")
    const packages = layer.rows.filter(({ kind }) => kind === "package")
    if (specs.length + packages.length !== layer.rows.length) fail(`${layer.id}: a row is neither a spec nor a package`)
    // A layer of one kind of row needs no sub-heading under its own.
    const split = specs.length > 0 && packages.length > 0
    if (specs.length > 0) {
      out.push(...(split ? ["### Specifications", ""] : []), ...table(["Id", "Title", "Level", "Status", "Requirement", "Revision"]))
      for (const r of specs) out.push(row([`[${r.id}](${r.file ?? fail(`${r.id}: no file`)})`, cellText(r.title), r.level ?? "—", r.specStatus ?? "—", r.requirement ?? "—", r.revision ?? "—"]))
      out.push("")
    }
    if (packages.length > 0) {
      out.push(...(split ? ["### Packages", ""] : []), ...table(["Package", "Version", "Manifest"]))
      for (const r of packages) out.push(row([`\`${r.title}\``, r["x-version"] ?? "—", `[\`${r["x-manifest"]}\`](../${r["x-manifest"]})`]))
      out.push("")
    }
  }
  out.push("## Open minors", "", "See [MINORS.md](MINORS.md) for the specifications and revisions in each open minor.")
  for (const { wire, minor, total, candidates } of minors) {
    out.push("", `### \`${wire}\`, minor \`${minor}\``, "")
    const count = `**${candidates} of ${total}** listed specifications are \`candidate\`.`
    out.push(wire === "atip/2" && minor === "2.0" ? `${count} **${total - candidates}** remain before the minor can close.` : count)
  }
  return `${out.join("\n")}\n`
}

// ---- check ----

const show = (value: unknown) => {
  const text = value === undefined ? "(none)" : JSON.stringify(value)
  return text.length > 80 ? `${text.slice(0, 80)}…` : text
}

/** The places where two documents differ: `repository.layers[0].rows[1].specStatus: stored "draft", recomputed "candidate"`. */
function differences(path: string, stored: unknown, fresh: unknown, out: string[]): void {
  const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
  if (object(stored) && object(fresh)) {
    for (const key of new Set([...Object.keys(stored), ...Object.keys(fresh)])) differences(`${path}.${key}`, stored[key], fresh[key], out)
  } else if (Array.isArray(stored) && Array.isArray(fresh)) {
    for (let at = 0; at < Math.max(stored.length, fresh.length); at++) differences(`${path}[${at}]`, stored[at], fresh[at], out)
  } else if (JSON.stringify(stored) !== JSON.stringify(fresh)) {
    out.push(`${path}: stored ${show(stored)}, recomputed ${show(fresh)}`)
  }
}

/** The problems of the committed files, each a line; empty when they are what a fresh run would write. Needs no canon. */
function check(): string[] {
  const shown = 10
  const source = read(schemaSourceFile)
  const wanted = /^sha256: ([0-9a-f]{64})$/m.exec(source)?.[1]
  const schemaText = read(schemaFile)
  if (wanted !== sha256(schemaText)) return [`${schemaFile}: is not the copy ${schemaSourceFile} names (sha256 ${wanted}); copy it again from the pinned commit`]
  const text = existsSync(join(repo, statusFile)) ? read(statusFile) : fail(`${statusFile} is missing; ${regenerate}`)
  const stored = JSON.parse(text) as Status
  const errors: string[] = []
  const schema = JSON.parse(schemaText) as JO
  validate(schema, stored as unknown as Json, schema, "", errors)
  if (errors.length > 0) return errors.slice(0, shown).map((error) => `${statusFile}: does not validate against ${schemaFile}: ${error}`)
  const found: string[] = []
  differences("", stored, collect(stored.canon), found)
  const problems = found.slice(0, shown).map((line) => `${statusFile}: ${line.replace(/^\./, "")}; ${regenerate}`)
  if (found.length > shown) problems.push(`${statusFile}: ${found.length - shown} more members differ; ${regenerate}`)
  const page = existsSync(join(repo, pageFile)) ? read(pageFile) : ""
  const fresh = render(stored)
  if (page !== fresh) {
    const [have, want] = [page.split("\n"), fresh.split("\n")]
    const line = have.findIndex((text, at) => text !== want[at])
    problems.push(`${pageFile}:${(line === -1 ? Math.min(have.length, want.length) : line) + 1}: is not the page of ${statusFile} (it has ${show(have[line])}, the page has ${show(want[line])}); ${regenerate}`)
  }
  return problems
}

// ---- main ----

const json = (status: Status) => `${JSON.stringify(status, null, 2)}\n`
const load = (): Status => JSON.parse(read(statusFile)) as Status
const modes = ["--write", "--check", "--collect", "--render"]
const mode = process.argv[2]
if (process.argv.length !== 3 || mode === undefined || !modes.includes(mode)) {
  console.error(`Usage: bun scripts/status.ts ${modes.join(" | ")}`)
  process.exit(2)
}
if (mode === "--write") {
  const status = collect(askCanon())
  writeFileSync(join(repo, statusFile), json(status))
  writeFileSync(join(repo, pageFile), render(load()))
  console.log(`wrote ${statusFile} and ${pageFile}`)
} else if (mode === "--collect") {
  process.stdout.write(json(collect(askCanon())))
} else if (mode === "--render") {
  process.stdout.write(render(load()))
} else {
  const problems = check()
  for (const problem of problems) console.error(`scripts/status.ts: ${problem}`)
  if (problems.length > 0) process.exit(1)
  console.log(`ok  ${statusFile} validates, equals a fresh collect, and ${pageFile} equals its render`)
}
