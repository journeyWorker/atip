// `bun scripts/status.ts --write` refreshes spec/STATUS.md; without --write it prints the fresh page for validate.sh.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const repo = join(import.meta.dir, "..")
const specGlob = "spec/ATIP-*.md"
const crateGlob = "crates/*/Cargo.toml"
const minorsFile = "spec/MINORS.md"
const packageFile = "packages/atip/package.json"
const statusFile = "spec/STATUS.md"
const statuses = ["draft", "candidate", "stable", "deprecated", "withdrawn"] as const
const levels = ["L0", "L1", "L2"] as const
const parts = ["Core", "CLI binding", "HTTP binding", "MCP binding"] as const

type SpecHeader = {
  id: string
  title: string
  wire: string
  status: (typeof statuses)[number]
  requirement: string
  "x-level"?: (typeof levels)[number]
  revisions: { rev: string }[]
}
type Spec = { file: string; header: SpecHeader; part: string; revision: string }
type Package = { name: string; version: string; file: string }
type OpenMinor = { wire: string; minor: string; total: number; candidates: number }
type StatusData = { sourceDigest: string; specs: Spec[]; packages: Package[]; minors: OpenMinor[] }

const row = (cells: readonly (string | number)[]) => `| ${cells.join(" | ")} |`
const table = (head: readonly string[]) => [row(head), row(head.map(() => "---"))]

function readSpec(file: string, text: string): Spec {
  const yaml = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1]
  if (yaml === undefined) throw new Error(`${file}: no YAML front matter`)
  // The checked headers give the wire, but not the binding. Binding specs have a cli-, http- or mcp- slug.
  const header = Bun.YAML.parse(yaml) as SpecHeader
  const binding = /^spec\/ATIP-\d{4}-(cli|http|mcp)-/.exec(file)?.[1]
  const part = header.wire === "none" ? "Governance" : binding === undefined ? "Core" : `${binding.toUpperCase()} binding`
  const revision = header.revisions.at(-1)?.rev
  if (revision === undefined) throw new Error(`${file}: no revision`)
  return { file, header, part, revision }
}

function readMinors(text: string): OpenMinor[] {
  return text.split(/^## /m).slice(1).map((section) => {
    const heading = /^`([^`]+)`, minor `(\d+\.\d+)`\n/.exec(section)
    if (heading === null) throw new Error(`${minorsFile}: expected a wire and minor heading`)
    const [, wire, minor] = heading
    let total = 0
    let candidates = 0
    for (const [, status] of section.matchAll(/^\| `ATIP-\d{4}` \| [\d.]+ \| (\w+) \|/gm)) {
      total++
      if (status === "candidate") candidates++
    }
    return { wire, minor, total, candidates }
  })
}

function collect(): StatusData {
  const files = [
    ...new Bun.Glob(specGlob).scanSync({ cwd: repo }),
    ...new Bun.Glob(crateGlob).scanSync({ cwd: repo }),
    minorsFile,
    packageFile,
  ].sort()
  const specs: Spec[] = []
  const packages: Package[] = []
  let minors: OpenMinor[] = []
  for (const file of files) {
    const text = readFileSync(join(repo, file), "utf8")
    if (file === minorsFile) {
      minors = readMinors(text)
    } else if (file === packageFile) {
      const { name, version } = JSON.parse(text) as Pick<Package, "name" | "version">
      packages.push({ name, version, file })
    } else if (file.startsWith("crates/")) {
      const { package: { name, version, publish } } = Bun.TOML.parse(text) as {
        package: Pick<Package, "name" | "version"> & { publish?: boolean | string[] }
      }
      if (publish !== false) packages.push({ name, version, file })
    } else {
      specs.push(readSpec(file, text))
    }
  }
  packages.sort((a, b) => Number(a.file === packageFile) - Number(b.file === packageFile) || a.name.localeCompare(b.name, "en"))
  // The digest covers what the page shows, not the files' bytes: a wording edit in a specification leaves it alone, so two
  // pull requests that edit different specifications do not conflict on the stamp.
  const shown = {
    specs: specs.map(({ file, header, part, revision }) => [file, header.id, header.title, part, header["x-level"] ?? null, header.status, header.requirement, revision]),
    packages: packages.map(({ name, version, file }) => [name, version, file]),
    minors: minors.map(({ wire, minor, total, candidates }) => [wire, minor, total, candidates]),
  }
  const sourceDigest = `sha256:${createHash("sha256").update(JSON.stringify(shown)).digest("hex")}`
  return { sourceDigest, specs, packages, minors }
}

function render({ sourceDigest, specs, packages, minors }: StatusData): string {
  const closure = minors.find(({ wire, minor }) => wire === "atip/2" && minor === "2.0")
  const lead = closure === undefined
    ? (minors.length === 0 ? "No minors are open." : "See [Open minors](#open-minors) for the current revision lists.")
    : `**${closure.candidates} of ${closure.total}** specifications in minor \`2.0\` are \`candidate\`; the minor closes when all are ([D61](../decisions/D61-release-as-draft.md)).`
  const out = [
    "# ATIP status",
    "",
    lead,
    "",
    `sourceDigest: ${sourceDigest}`,
    "",
    "Generated by `bun scripts/status.ts --write`. The summary excludes specifications outside the protocol contract.",
    "",
    "## Summary",
    "",
    ...table(["Part", ...statuses, ...levels]),
  ]
  const totals = Array<number>(statuses.length + levels.length).fill(0)
  for (const part of parts) {
    const counts = Array<number>(totals.length).fill(0)
    for (const spec of specs) {
      if (spec.part !== part) continue
      counts[statuses.indexOf(spec.header.status)]++
      const level = spec.header["x-level"]
      if (level !== undefined) counts[statuses.length + levels.indexOf(level)]++
    }
    for (const [index, count] of counts.entries()) totals[index] += count
    out.push(row([part, ...counts]))
  }
  out.push(row(["**Total**", ...totals]))

  out.push(
    "", "## Specifications", "",
    "- **Level**: the conformance level of the specification's body; individual rules can name another level. See [Levels](LEVELS.md).",
    "- **Requirement**: whether a party the specification binds may omit it (`optional`) or not (`mandatory`).",
    "- **Part**: the transport-independent core, a transport binding, or governance for the specifications themselves.",
    "- **Wire**: the versioned protocol contract (`atip/2`); a specification with `wire: none` is outside that contract.",
    "",
    ...table(["Id", "Title", "Part", "Level", "Status", "Requirement", "Revision"]),
  )
  for (const { file, header, part, revision } of specs) {
    out.push(row([`[${header.id}](${file.slice("spec/".length)})`, header.title.replace(/\|/g, "\\|"), part, header["x-level"] ?? "—", header.status, header.requirement, revision]))
  }

  out.push("", "## Packages", "", ...table(["Package", "Version", "Manifest"]))
  for (const { file, name, version } of packages) {
    out.push(row([`\`${name}\``, version, `[\`${file}\`](../${file})`]))
  }
  out.push("", "## Open minors", "", "See [MINORS.md](MINORS.md) for the specifications and revisions in each open minor.")
  for (const { wire, minor, total, candidates } of minors) {
    out.push("", `### \`${wire}\`, minor \`${minor}\``, "")
    const count = `**${candidates} of ${total}** listed specifications are \`candidate\`.`
    out.push(wire === "atip/2" && minor === "2.0" ? `${count} **${total - candidates}** remain before the minor can close.` : count)
  }
  return `${out.join("\n")}\n`
}

const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
  console.error("Usage: bun scripts/status.ts [--write]")
  process.exit(2)
}
const status = render(collect())
if (args[0] === "--write") {
  writeFileSync(join(repo, statusFile), status)
  console.log(`wrote ${statusFile}`)
} else {
  process.stdout.write(status)
}
