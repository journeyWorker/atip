// Checks that every citation of a section of the spec resolves: the document exists and has the section, the step, the
// rule or the table the citation names. Run through scripts/validate.sh; needs no packages.
//
//   bun run scripts/citations.ts [repo]            exits 1 on a citation that does not resolve or cannot be classified
//   bun run scripts/citations.ts [repo] --forms    also lists each form of citation with its count
//
// Anchors are read from spec/*.md: numbered headings and annex headings (`7.4`, `S2`), numbered paragraphs (`2.1.3`),
// numbered list items and table rows under an anchor (`7.4 step 5`, `S2 rule 13`), and tables named in a heading or at the
// start of a paragraph or item (`Table T10`). Citations are read from the files in SCANNED, in the forms of DOC_HEADS and the
// table, annex and section forms after them. A table with no binding named, in a file that names none, fails as unclassified.
// A step, a rule, a section or a bare section number that names no document leans on its context: it is counted and, with
// --forms, listed, and not checked.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const repo = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : join(import.meta.dir, "..")
const showForms = process.argv.includes("--forms")

const ANNEX: Record<string, string> = { S: "annex-design", V: "annex-domains", F: "annex-fields", Q: "annex-query" }
const BINDINGS = ["cli", "http", "mcp"]
const SPEC_DOCS = ["core", "binding-cli", "binding-http", "binding-mcp", "annex-design", "annex-domains", "annex-fields", "annex-query", "ATIP-0000"]

// ---- the anchors of the spec ----
type Anchors = { sections: Set<string>; items: Map<string, Set<number>>; tables: Map<string, string> }
const anchors = new Map<string, Anchors>()

const HEADING = /^#{1,6}\s+([SFVQ]?\d+(?:\.\d+)*)\.?\s/
const PARAGRAPH = /^\s*(?:[-*]\s+)?(\d+(?:\.\d+)+)\.\s/
const ITEM = /^\s{0,4}(?:\|\s*)?(\d+)\.\s/
const TABLE_NAMES = /\bTables?\s+(T\d+[a-z]?(?:(?:,|\s+and|,\s+and|\s+to)\s+T\d+[a-z]?)*)/

for (const doc of SPEC_DOCS) {
  const path = join(repo, "spec", `${doc}.md`)
  if (!existsSync(path)) continue
  const found: Anchors = { sections: new Set(), items: new Map(), tables: new Map() }
  let current = ""
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const own = HEADING.exec(line)?.[1] ?? PARAGRAPH.exec(line)?.[1]
    if (own !== undefined) {
      current = own
      found.sections.add(own)
      if (!found.items.has(own)) found.items.set(own, new Set())
    } else {
      const item = ITEM.exec(line)?.[1]
      if (item !== undefined && current !== "") found.items.get(current)?.add(Number(item))
    }
    const names = TABLE_NAMES.exec(line)?.[1]
    if (names !== undefined && current !== "" && (own !== undefined || ITEM.test(line))) for (const name of names.match(/T\d+[a-z]?/g) ?? []) found.tables.set(name, current)
  }
  anchors.set(doc, found)
}

// ---- the files with citations ----
type Source = { path: string; lines: string[]; spec: boolean; doc?: string }
const SKIP = new Set(["node_modules", "target", "dist", ".git"])
const walk = (dir: string, keep: (path: string) => boolean): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (SKIP.has(entry.name)) continue
    if (entry.isDirectory()) out.push(...walk(path, keep))
    else if (keep(path)) out.push(path)
  }
  return out
}
const SCANNED: string[] = [
  ...walk("crates", (p) => p.endsWith(".rs")),
  ...walk("packages/atip/src", () => true),
  ...walk("packages/atip/test", () => true),
  ...walk("scripts", (p) => /^scripts\/[^/]+\.ts$/.test(p) && p !== "scripts/citations.ts"),
  ...walk("approaches", (p) => p.endsWith(".md")),
  ...walk("spec", (p) => p.endsWith(".md")),
  "examples/README.md",
  "README.md",
  "CHANGELOG.md",
].filter((p) => existsSync(join(repo, p)) && statSync(join(repo, p)).isFile())

/** The lines of a file that carry citations: all of them, but of CHANGELOG.md only the entries marked unreleased (the rest is history). */
const sourceOf = (path: string): Source => {
  let lines = readFileSync(join(repo, path), "utf8").split("\n")
  if (path === "CHANGELOG.md") {
    let unreleased = false
    lines = lines.map((line) => {
      if (line.startsWith("## ")) unreleased = line.includes("(unreleased)")
      return unreleased ? line : ""
    })
  }
  const code = /\.(rs|ts|mjs)$/.test(path)
  if (code) lines = lines.map((line) => line.replace(/^\s*(?:\/\/[/!]?|\*)\s?/, ""))
  const doc = path.startsWith("spec/") ? SPEC_DOCS.find((d) => path === `spec/${d}.md`) : undefined
  return { path, lines, spec: doc !== undefined, ...(doc === undefined ? {} : { doc }) }
}

// ---- the citations ----
type Citation = { path: string; line: number; text: string; form: string; doc?: string; anchor?: string; steps?: number[]; kind?: string; end?: number }
const found: Citation[] = []
const unclassified: string[] = []
const relative: string[] = []

const NUMBER = String.raw`\d+(?:\.\d+)*(?![\w]|-\d|\.\d)`
const ANCHOR = String.raw`(?:[SFVQ]\d+(?![\w.]\d)|${NUMBER})`
const NUMBERS = String.raw`\d+(?:\s*(?:-|–|to|and|,)\s*\d+)*`
const QUALIFIER = String.raw`(?:\s+R\d)?(?:,?\s+(?:(?:step|rule|item)\s+(\d+)|(?:steps|rules|items)\s+(${NUMBERS}))(?!\s+of\b))?`
const SEPARATOR = String.raw`(?:\s*,\s*|\s+and\s+|\s+or\s+|\s*[–-]\s*|\s+to\s+)`
const LIST = new RegExp(String.raw`\`?\s*(${ANCHOR})${QUALIFIER}`, "y")
const DOC_HEADS: Array<{ form: string; re: RegExp; doc: (m: RegExpExecArray) => string | undefined }> = [
  { form: "spec/<doc>.md N", re: /(?<![\w/.-])spec\/(core|binding-cli|binding-http|binding-mcp|annex-design|annex-domains|annex-fields|annex-query)\.md`?\s+(?=[SFVQ]?\d)/g, doc: (m) => m[1] },
  { form: "<doc>.md N", re: /(?<![\w/.-])(binding-cli|binding-http|binding-mcp|annex-design|annex-domains|annex-fields|annex-query)\.md`?\s+(?=[SFVQ]?\d)/g, doc: (m) => m[1] },
  { form: "binding-<x> N", re: /(?<![\w/.-])binding-(cli|http|mcp)`?\s+(?=\d)/g, doc: (m) => `binding-${m[1]}` },
  { form: "annex-<x> N", re: /(?<![\w/.-])annex-(design|domains|fields|query)`?\s+(?=[SFVQ]?\d)/g, doc: (m) => `annex-${m[1]}` },
  { form: "<X> binding N", re: /(?<![\w/.-])(CLI|HTTP|MCP)\s+binding`?\s+(?=\d)/g, doc: (m) => `binding-${(m[1] ?? "").toLowerCase()}` },
  { form: "core N", re: /(?<![\w/.-])core`?\s+(?=\d)/g, doc: () => "core" },
  { form: "<x> N", re: /(?<![\w/.-])(cli|http|mcp)`?\s+(?=\d)/g, doc: (m) => `binding-${m[1]}` },
  { form: "Annex <L>N", re: /(?<![\w/.-])Annex\s+(?=[SFVQ]\d)/g, doc: () => undefined },
]

/** The numbers of a list of steps: `2, 7 and 8` is 2, 7, 8; `4-6` and `1 to 3` are ranges. */
const expand = (list: string | undefined): number[] => {
  const out: number[] = []
  const parts = (list ?? "").split(/\s*(?:and|,)\s*/).filter((part) => part !== "")
  for (const part of parts) {
    const [from, to] = part.split(/\s*(?:-|–|to)\s*/).map(Number)
    if (from === undefined) continue
    for (let n = from; n <= (to ?? from); n++) out.push(n)
  }
  return out
}

/** Parses the list of anchors that follows a document head: `4.1.2 and 4.1.3`, `7.4 step 5`, `S1 and S2`, `4.3 steps 4-6`. */
const readList = (text: string, from: number, doc: string | undefined) => {
  const out: Array<{ anchor: string; doc: string | undefined; steps: number[]; end: number }> = []
  let at = from
  for (;;) {
    LIST.lastIndex = at
    const m = LIST.exec(text)
    if (m === null) break
    const anchor = m[1] ?? ""
    const entry = { anchor, doc: doc ?? ANNEX[anchor[0] ?? ""] ?? out[out.length - 1]?.doc, steps: expand(m[2] ?? m[3]), end: at + m[0].length }
    out.push(entry)
    at = entry.end
    const next = new RegExp(`(?:\\s*\\([a-z]\\))?${SEPARATOR}(?=${ANCHOR})`, "y")
    next.lastIndex = at
    const sep = next.exec(text)
    if (sep === null) break
    at += sep[0].length
  }
  return out
}

/** The binding a file is about, from its path: `crates/atip/src/check/http_exchange.rs` is `http`; none when its path names none or several. */
const bindingOfPath = (path: string): string | undefined => {
  const named = BINDINGS.filter((b) => path.split(/[/_.-]/).includes(b))
  return named.length === 1 ? named[0] : undefined
}

const scan = (source: Source) => {
  const text = source.lines.join("\n")
  const starts: number[] = []
  let offset = 0
  for (const line of source.lines) {
    starts.push(offset)
    offset += line.length + 1
  }
  const lineAt = (at: number) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((starts[mid] ?? 0) <= at) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
  const consumed: Array<[number, number]> = []
  const isConsumed = (at: number) => consumed.some(([a, b]) => at >= a && at < b)
  const add = (at: number, end: number, c: Omit<Citation, "path" | "line" | "text">) => {
    consumed.push([at, end])
    found.push({ path: source.path, line: lineAt(at), text: text.slice(at, end).replace(/\s+/g, " "), end, ...c })
  }
  /** The binding a table is of when a citation of one binding comes right before it: `HTTP binding 4.1, Table T3`, `http 4.3 step 7, Table T10`. */
  const nearestDocBefore = (at: number): string | undefined => {
    let last: Citation | undefined
    for (const c of found) if (c.path === source.path && c.kind === "section" && c.end !== undefined && c.end <= at && (last?.end ?? -1) < c.end) last = c
    if (last?.doc !== undefined && last.doc.startsWith("binding-") && last.end !== undefined && /^[\s,;(`]*(?:and |or |of )?\s*$/.test(text.slice(last.end, at))) return last.doc
    // the binding named right before the table: `HTTP binding Table T2`, `binding-http Table T2`
    const named = /(?:(CLI|HTTP|MCP)\s+binding|binding-(cli|http|mcp)(?:\.md)?)`?\s+$/.exec(text.slice(Math.max(0, at - 24), at))
    const b = (named?.[1] ?? named?.[2])?.toLowerCase()
    return b === undefined ? undefined : `binding-${b}`
  }

  // a document head and its list of anchors
  for (const head of DOC_HEADS) {
    head.re.lastIndex = 0
    for (let m = head.re.exec(text); m !== null; m = head.re.exec(text)) {
      if (isConsumed(m.index)) continue
      const doc = head.doc(m)
      const list = readList(text, m.index + m[0].length, doc)
      if (list.length === 0) continue
      const end = list[list.length - 1]?.end ?? m.index
      const prefixed = /(?:step|rule|item)s?\s+(\d+(?:\s*(?:-|–|to|and|,)\s*\d+)*)\s+of\s+$/.exec(text.slice(Math.max(0, m.index - 40), m.index))
      if (prefixed !== null && list[0] !== undefined) list[0].steps = expand(prefixed[1])
      for (const entry of list) add(m.index, entry.end, { form: head.form, ...(entry.doc === undefined ? {} : { doc: entry.doc }), anchor: entry.anchor, steps: entry.steps, kind: "section" })
      consumed.push([m.index, end])
      head.re.lastIndex = end
    }
  }

  // tables: `Table T10`, `Tables T5, T6`, with a step
  const tables = new RegExp(String.raw`(?<![\w/.-])Tables?\s+T\d+[a-z]?(?:(?:,|\s+and|,\s+and|\s+to)\s+T\d+[a-z]?)*(?:,?\s+(?:(?:step)\s+(\d+)|(?:steps)\s+(${NUMBERS})))?( of (?:each|the three|every) binding)?`, "g")
  for (let m = tables.exec(text); m !== null; m = tables.exec(text)) {
    const names = m[0].match(/T\d+[a-z]?/g) ?? []
    const steps = expand(m[1] ?? m[2])
    const every = m[3] !== undefined
    const doc = nearestDocBefore(m.index) ?? (source.doc?.startsWith("binding-") ? source.doc : undefined) ?? (bindingOfPath(source.path) === undefined ? undefined : `binding-${bindingOfPath(source.path)}`)
    for (const name of names) {
      // a table that only one binding has needs no more to say which
      const only = BINDINGS.filter((b) => anchors.get(`binding-${b}`)?.tables.has(name))
      if (doc === undefined && !every && only.length === 1) add(m.index, m.index + m[0].length, { form: "Table T<n> (one binding has it)", doc: `binding-${only[0]}`, anchor: name, steps, kind: "table" })
      else if (every) for (const b of BINDINGS) add(m.index, m.index + m[0].length, { form: "Table T<n> of each binding", doc: `binding-${b}`, anchor: name, steps, kind: "table" })
      else add(m.index, m.index + m[0].length, { form: "Table T<n>", ...(doc === undefined ? {} : { doc }), anchor: name, steps, kind: "table" })
    }
  }

  // a section named in the spec's own words: `section 9`, `sections 5 and 8`
  if (source.spec) {
    const own = /(?<![\w/.-])sections?\s+(?=\d)/g
    for (let m = own.exec(text); m !== null; m = own.exec(text)) {
      if (isConsumed(m.index)) continue
      const list = readList(text, m.index + m[0].length, source.doc)
      for (const entry of list) add(m.index, entry.end, { form: "section N (spec)", ...(source.doc === undefined ? {} : { doc: source.doc }), anchor: entry.anchor, steps: entry.steps, kind: "section" })
    }
    // a bare number in the spec's own words, `(7.4)`, `12.4`, `step 5` after one: in the document the file is
    const bare = /(?<![\w./`"'§$#:=-])(\d+(?:\.\d+)+)(?![\w]|-\d|\.\d)/g
    for (let m = bare.exec(text); m !== null; m = bare.exec(text)) {
      if (isConsumed(m.index) || isAnchorDefinition(text, m.index)) continue
      const before = text.slice(Math.max(0, m.index - 14), m.index)
      if (/(?:OpenAPI|ATIP|RFC|YAML|version|minor|draft|ES|v)\s*$/.test(before)) continue
      if (m[1]?.split(".").includes("0")) continue
      add(m.index, m.index + m[0].length, { form: "bare N.N (spec)", ...(source.doc === undefined ? {} : { doc: source.doc }), anchor: m[1] ?? "", steps: [], kind: "section" })
    }
  }
  // a section number with no document outside the spec: it leans on its context and is listed, not checked
  if (!source.spec) {
    const loneNumber = /(?<![\w./`"'§$#:=-])(\d+(?:\.\d+)+)(?![\w]|-\d|\.\d)/g
    for (let m = loneNumber.exec(text); m !== null; m = loneNumber.exec(text)) {
      const before = text.slice(Math.max(0, m.index - 14), m.index)
      if (isConsumed(m.index) || /RFC\s*\d+[^)]{0,40}$/.test(text.slice(Math.max(0, m.index - 60), m.index)) || /(?:OpenAPI|ATIP|RFC|YAML|version|minor|draft|ES|v|Bun|MSRV|crate|atip|atip-check|ECMA-262|JSON-RPC|Spec|Unicode|\.md`?)\s*$/.test(before) || m[1]?.split(".").includes("0")) continue
      relative.push(`${source.path}:${lineAt(m.index)}: ${text.slice(Math.max(0, m.index - 20), m.index + 12).replace(/\s+/g, " ")}`)
    }
  }

  // a whole annex: `Annex V`
  const annex = /(?<![\w/.-])Annex\s+([SFVQ])(?![\w.])/g
  for (let m = annex.exec(text); m !== null; m = annex.exec(text)) {
    if (!isConsumed(m.index)) add(m.index, m.index + m[0].length, { form: "Annex <L> (whole)", doc: ANNEX[m[1] ?? ""], anchor: "", kind: "annex" })
  }

  // a step, a rule or a section named without its document leans on its context (the module, the paragraph, the section the
  // line is in): it is counted and listed, not checked. A section of an RFC is none of these.
  const loose = /(?<![\w/.-])(?:steps?|rules?|sections?)\s+(?=\d)/g
  for (let m = loose.exec(text); m !== null; m = loose.exec(text)) {
    if (isConsumed(m.index) || /RFC\s*\d*[^.]{0,30}$/.test(text.slice(Math.max(0, m.index - 40), m.index))) continue
    relative.push(`${source.path}:${lineAt(m.index)}: ${text.slice(m.index, m.index + 28).replace(/\s+/g, " ")}`)
  }
  return { text, lineAt, isConsumed }
}

/** Whether the number at `at` is the number an anchor is defined by: at the start of a heading or of a numbered paragraph. */
const isAnchorDefinition = (text: string, at: number): boolean => {
  const start = text.lastIndexOf("\n", at - 1) + 1
  return /^\s*(?:#{1,6}\s+|[-*]\s+)?$/.test(text.slice(start, at)) && /^\d+(?:\.\d+)+\.\s/.test(text.slice(at, at + 24))
}

for (const path of SCANNED) scan(sourceOf(path))

// ---- resolution ----
const failures: string[] = []
for (const c of found) {
  const where = `${c.path}:${c.line}`
  if (c.doc === undefined) {
    unclassified.push(`${where}: ${c.text}: no document (${c.kind === "table" ? "a table of the three bindings; name the binding" : "none named"})`)
    continue
  }
  const doc = anchors.get(c.doc)
  if (doc === undefined) {
    failures.push(`${where}: ${c.text}: there is no spec/${c.doc}.md`)
    continue
  }
  let anchor = c.anchor ?? ""
  if (c.kind === "annex") continue
  if (c.kind === "table") {
    const target = doc.tables.get(anchor)
    if (target === undefined) {
      failures.push(`${where}: ${c.text}: spec/${c.doc}.md has no ${c.form === "Table T<n>" ? `Table ${anchor}` : anchor}`)
      continue
    }
    anchor = target
  } else if (!doc.sections.has(anchor)) {
    failures.push(`${where}: ${c.text}: spec/${c.doc}.md has no section ${anchor}`)
    continue
  }
  const items = doc.items.get(anchor) ?? new Set<number>()
  for (const n of c.steps ?? []) if (!items.has(n)) failures.push(`${where}: ${c.text}: ${anchor} of spec/${c.doc}.md has no item ${n}`)
}

if (showForms) {
  const counts = new Map<string, number>()
  for (const c of found) counts.set(c.form, (counts.get(c.form) ?? 0) + 1)
  for (const [form, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(6)}  ${form}`)
}
if (showForms) for (const line of relative) console.log(`relative  ${line}`)
for (const line of [...failures, ...unclassified]) console.log(`FAIL  ${line}`)
console.log(`${found.length} citations in ${SCANNED.length} files, ${failures.length} unresolved, ${unclassified.length} unclassified; ${relative.length} steps, rules, sections and section numbers named without a document are not checked (--forms lists them)`)
if (failures.length + unclassified.length > 0) process.exit(1)
