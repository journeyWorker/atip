// The pair measure of the levels (apply plan 7.3): for every rule of the checker (`def(...)` of crates/atip-check/src/checks/mod.rs)
// and every citation of a numbered specification in its `rules`, the rule's level is one of the levels the cited section holds.
// A section holds the level of its header when one of its sentences carries no phrase "At Lx" (or carries one after some text of
// its own), and the levels of its phrases (scripts/specs.ts, X6). In a table the reach of a phrase is the row; a list or a table
// a sentence introduces with a colon belongs to it. A section cited by its number alone is its lead (the prose before its first paragraph, which
// has no number of its own) when it has a lead and no table or list; otherwise it is the whole section, its table and paragraphs included.
// A rule that cites a whole section which also holds a sentence of a level above the rule's must cite the paragraph, or the steps of the
// table, it judges (`ATIP-0008` 3 holds 3.1, L1, and 3.2, L0: an L0 rule citing "3" passed and judged 3.1; `ATIP-0038` 1 is a table
// of L0, L1 and L2 steps). That is the simpler sound check: it asks for a citation, not for a reading of which sentences the rule
// judges. A citation that names steps is read step by step: each listed step must hold a sentence of the rule's level, or none above it. A pair that does not hold fails the run.
//
//   bun run scripts/levels.ts [repo]        one line per pair that does not hold; exits 1 on any
//
// The pairs the owner has not settled are named in EXCEPTIONS (none today); a listed pair that holds, or a pair that fails and is
// not listed, fails the run.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { dirRoot, levelOf, LEVEL_PHRASE, LEVEL_TOKEN, loadSpecs, withoutCode } from "./specs.ts"

const EXCEPTIONS: string[] = []

type Unit = { section: string; step: string; levels: Set<string>; table: boolean }
type Rule = { id: string; level: string; cites: string[] }

/** The text of a unit with its marker (heading number, paragraph number, bold title, list marker) taken off. */
const stripMarker = (text: string): string =>
  text
    .replace(/^\s*#{1,6}\s+\S+\s*/, "")
    .replace(/^\s*(?:[-*]\s+)?\d+(?:\.\d+)*\.\s+/, "")
    .replace(/^\s*[-*]\s+/, "")
    .replace(/^\*\*[^*]*\*\*\s*/, "")

/** The levels one sentence holds: its phrases', and the header's when text of its own comes before the first phrase. */
const sentenceLevels = (sentence: string, header: string): { levels: Set<string>; phrased: boolean } => {
  const phrases = [...sentence.matchAll(LEVEL_PHRASE)]
  if (phrases.length === 0) return { levels: new Set([header]), phrased: false }
  const levels = new Set(phrases.flatMap((m) => [...m[0].matchAll(LEVEL_TOKEN)].map((t) => t[0])))
  const before = sentence.slice(0, phrases[0]?.index ?? 0).replace(/[\s,;:()*|`.-]+/g, "")
  if (before.length > 0) levels.add(header)
  return { levels, phrased: true }
}

const unitsOf = (body: string, header: string): Unit[] => {
  const lines = withoutCode(body)
  const units: Unit[] = []
  let section = ""
  let step = ""
  let inherit: Set<string> | undefined
  let current: { text: string; section: string; step: string; row: boolean; item: boolean } | undefined
  const close = () => {
    if (current === undefined) return
    const { text, row, item } = current
    const levels = new Set<string>()
    let phrased = false
    const cells = row ? text.split("|").slice(1) : [stripMarker(text)]
    let last: Set<string> | undefined
    for (const cell of cells) {
      for (const sentence of cell.split(/(?<=\.)\s+(?=[A-Z`"(*\d])|;\s+(?=[Aa]t L[0-2])/)) {
        if (sentence.trim() === "") continue
        const found = sentenceLevels(sentence, header)
        phrased ||= found.phrased
        // in a table the phrase reaches the row: a cell without a phrase holds no level of its own
        if (!row || found.phrased) for (const level of found.levels) levels.add(level)
        last = found.levels
        if (sentence.trimEnd().endsWith(":") && found.phrased) inherit = found.levels
      }
    }
    if (row && !phrased) levels.add(header)
    if (!phrased && (row || item) && inherit !== undefined) for (const level of inherit) levels.add(level)
    if (levels.size === 0 && last !== undefined) for (const level of last) levels.add(level)
    if (!row && !item) {
      if (!text.trimEnd().endsWith(":")) inherit = undefined
    }
    units.push({ section: current.section, step: current.step, levels, table: row || item })
    current = undefined
  }
  lines.forEach((line, i) => {
    const blank = line.trim() === ""
    const heading = /^#{1,6}\s+(\d+(?:\.\d+)*)\.?\s/.exec(line)
    const paragraph = /^\s*(?:[-*]\s+)?(\d+(?:\.\d+)+)\.\s/.exec(line)
    const rowStep = /^\s*\|\s*(\d+)\.\s/.exec(line)
    const itemStep = /^\s{0,3}(\d+)\.\s/.exec(line)
    const isRow = /^\s*\|/.test(line)
    const isItem = /^\s*(?:[-*]\s|\d+\.\s)/.test(line)
    const startsUnit = isRow || isItem || /^\s*#{1,6}\s/.test(line) || paragraph !== null
    if (blank) {
      close()
      return
    }
    if (current === undefined || startsUnit) {
      close()
      if (heading !== null || paragraph !== null) {
        section = (heading ?? paragraph)?.[1] ?? ""
        step = ""
        inherit = undefined
      } else if (rowStep !== null) step = rowStep[1] ?? ""
      else if (itemStep !== null) step = itemStep[1] ?? ""
      else if (isRow || ((i === 0 || (lines[i - 1] ?? "").trim() === "") && /^\S/.test(line) && !isItem)) step = isRow ? "" : ""
      current = { text: line, section, step, row: isRow && heading === null, item: isItem && !isRow && heading === null && paragraph === null }
      if (heading !== null) {
        current = undefined
        return
      }
      if (paragraph !== null) current.item = false
      return
    }
    current.text += ` ${line.trim()}`
  })
  close()
  return units
}

/** The sections a citation names: `1.1, 2.1`, `1 step 4`, `1 steps 1, 3 and 5`. */
const parseCitation = (cite: string): { doc: string; sections: string[]; steps: string[] } | undefined => {
  const m = /^(ATIP-\d{4})(?:\s+(.*))?$/.exec(cite)
  if (m === null) return undefined
  const rest = m[2] ?? ""
  if (rest === "") return { doc: m[1] ?? "", sections: [], steps: [] }
  const stepAt = rest.search(/\bsteps?\b/)
  if (stepAt >= 0) {
    return { doc: m[1] ?? "", sections: [rest.slice(0, stepAt).trim()], steps: [...rest.slice(stepAt).matchAll(/\d+/g)].map((n) => n[0]) }
  }
  return { doc: m[1] ?? "", sections: rest.split(/\s*,\s*/).filter((x) => x !== ""), steps: [] }
}

/** The rules of the checker with their levels and cited sections, read from `def(...)` of checks/mod.rs. */
const rulesOf = (source: string): Rule[] =>
  [...source.matchAll(/def\(\s*"([^"]+)",\s*(\d),\s*[MS],\s*(?:true|false),\s*&\[([^\]]*)\],?\s*\)/g)].map((m) => ({
    id: m[1] ?? "",
    level: `L${m[2] ?? "0"}`,
    cites: [...(m[3] ?? "").matchAll(/"([^"]+)"/g)].map((c) => c[1] ?? ""),
  }))

const main = () => {
  const repo = process.argv[2] ?? join(import.meta.dir, "..")
  const specs = loadSpecs(dirRoot(repo))
  const units = new Map(specs.map((s) => [s.id, unitsOf(s.body, levelOf(s))]))
  const rules = rulesOf(readFileSync(join(repo, "crates/atip-check/src/checks/mod.rs"), "utf8"))
  const failed: string[] = []
  const unmet = new Set<string>()
  let pairs = 0
  for (const rule of rules) {
    for (const cite of rule.cites) {
      const parsed = parseCitation(cite)
      if (parsed === undefined) continue
      const held = units.get(parsed.doc)
      if (held === undefined) {
        failed.push(`${rule.id} ${cite}: no such specification`)
        continue
      }
      pairs++
      // A section cited by its number alone is its lead (the prose before its first paragraph, which has no number of its own) when it
      // has a lead and no table or list; otherwise it is the whole section: its own text, its table and its paragraphs. Steps named
      // in the citation narrow it to those steps.
      const own = held.filter((unit) => parsed.sections.includes(unit.section) && (parsed.steps.length === 0 || parsed.steps.includes(unit.step)))
      const lead = parsed.steps.length === 0 && own.length > 0 && own.every((unit) => !unit.table)
      const inside = lead ? own : held.filter((unit) => {
        if (parsed.sections.length === 0) return true
        if (!parsed.sections.some((s) => unit.section === s || unit.section.startsWith(`${s}.`))) return false
        return parsed.steps.length === 0 || parsed.steps.includes(unit.step)
      })
      const wholeSection = !lead && parsed.steps.length === 0 && parsed.sections.some((x) => !x.includes("."))
      const levels = new Set(inside.flatMap((unit) => [...unit.levels]))
      if (inside.length === 0) {
        failed.push(`${rule.id} ${cite}: the section holds no sentence`)
        continue
      }
      // A rule judges the sentences it cites. When the cited section also holds a sentence of a level above the rule's, the
      // citation does not say which the rule judges (ATIP-0008 3 holds 3.1, L1, and 3.2, L0): it must name the paragraph.
      const above = [...levels].filter((level) => level > rule.level)
      if (levels.has(rule.level) && above.length > 0 && wholeSection) {
        // a section that has a lead and gained a table or list is read whole: say so, since the rule's text did not change
        const gained = own.some((unit) => unit.table) && own.some((unit) => !unit.table)
        const why = gained ? `${parsed.doc} ${parsed.sections.join(", ")} has a lead and a table or list, so a bare number reads as the whole section (a lead alone is read as the lead): ` : ""
        failed.push(`${rule.id} (${rule.level}) cites ${cite}, a section that also holds ${above.sort().join(" and ")}: ${why}cite the paragraph or the steps it judges`)
        continue
      }
      // A steps list is read step by step: a step that holds only levels above the rule's is a sentence the rule does not judge.
      const stepsAbove = parsed.steps.filter((step) => {
        const held = inside.filter((unit) => unit.step === step).flatMap((unit) => [...unit.levels])
        return held.length === 0 || (!held.includes(rule.level) && held.some((level) => level > rule.level))
      })
      if (stepsAbove.length > 0) {
        failed.push(`${rule.id} (${rule.level}) cites ${cite}: step ${stepsAbove.join(", ")} holds no sentence of that level`)
        continue
      }
      if (levels.has(rule.level)) continue
      const key = `${rule.id} ${cite}`
      if (EXCEPTIONS.includes(key)) {
        unmet.add(key)
        continue
      }
      failed.push(`${rule.id} (${rule.level}) cites ${cite}, which holds ${[...levels].sort().join(" and ")}`)
    }
  }
  for (const key of EXCEPTIONS) if (!unmet.has(key)) failed.push(`${key}: listed as an exception and it holds`)
  for (const line of failed) console.log(`FAIL  ${line}`)
  console.log(`${rules.length} rules, ${pairs} pairs of a rule and a numbered section, ${failed.length} do not hold`)
  if (failed.length > 0) process.exit(1)
}

main()
