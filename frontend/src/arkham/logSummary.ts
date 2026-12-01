import {
  groupLogEntries,
  type LogEntry,
  type LogKind,
  type LogTone,
} from '@/arkham/types/GameLog'
import { renderLogPart, type TranscriptContext } from '@/arkham/logTranscript'

export interface ActionSummaryItem {
  id: string
  seq: number
  kind: LogKind
  tone: LogTone | null
  text: string
  detail?: string
}

export interface ActionSummarySection {
  id: string
  round: number | null
  phase: string | null
  title: string
  items: ActionSummaryItem[]
}

function renderEntryLine(entry: LogEntry, ctx: TranscriptContext): string {
  return entry.body
    .map((part) => renderLogPart(part, ctx))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

function structureKey(entry: LogEntry): string | null {
  const first = entry.body[0]
  if (first?.tag === 'LogI18n') return first.contents[0]
  return null
}

function isUsefulMechanicChild(entry: LogEntry): boolean {
  const key = structureKey(entry)
  if (!key) return entry.kind === 'Test' || entry.kind === 'Record'
  return (
    key.includes('defeated') ||
    key.includes('discover') ||
    key.includes('clue') ||
    key.includes('damage') ||
    key.includes('horror') ||
    key.includes('evade') ||
    key.includes('advance') ||
    key.includes('spawn') ||
    key.includes('draw') ||
    key.includes('doom')
  )
}

/**
 * Collapses a detailed Arkham game log into concise, per-turn / per-phase
 * summary cards suitable for quickly seeing what a teammate (AI or human) did.
 */
export function buildActionSummarySections(
  entries: readonly LogEntry[],
  ctx: TranscriptContext,
): ActionSummarySection[] {
  const grouped = groupLogEntries(entries)
  const sections: ActionSummarySection[] = []
  let current: ActionSummarySection | null = null
  let currentRound: number | null = null
  let currentPhase: string | null = null

  const openSection = (title: string, seq: number, round: number | null, phase: string | null) => {
    if (current && current.items.length === 0 && current.title === title) return
    const next: ActionSummarySection = {
      id: `sec-${sections.length}-${seq}`,
      round,
      phase,
      title,
      items: [],
    }
    sections.push(next)
    current = next
  }

  const ensureSection = (entry: LogEntry) => {
    const r = entry.context.round ?? currentRound
    const p = entry.context.phase ?? currentPhase
    if (!current) {
      const fallbackTitle = entry.context.turn || p || (r ? `Round ${r}` : 'Summary')
      openSection(fallbackTitle, entry.seq, r, p)
    }
  }

  for (let i = 0; i < grouped.length; i += 1) {
    const item = grouped[i]

    if (item.kind === 'group') {
      const firstMemberEntry = item.members.find((m) => m.kind === 'entry')?.entry ?? null
      const firstEntry = item.header ?? firstMemberEntry ?? item.summary
      if (!firstEntry) continue
      ensureSection(firstEntry)
      const headerText = item.header ? renderEntryLine(item.header, ctx) : ''
      const summaryText = item.summary ? renderEntryLine(item.summary, ctx) : ''
      const fallbackText =
        !headerText && !summaryText && firstMemberEntry
          ? renderEntryLine(firstMemberEntry, ctx)
          : ''
      const text = headerText || summaryText || fallbackText
      const detail = headerText && summaryText && summaryText !== headerText ? summaryText : undefined
      if (text) {
        current!.items.push({
          id: `grp-${item.id}-${i}`,
          seq: firstEntry.seq,
          kind: item.summary?.kind ?? firstEntry.kind,
          tone: item.summary?.tone ?? firstEntry.tone,
          text,
          detail,
        })
      }
      continue
    }

    const entry = item.entry
    if (entry.context.round !== null) currentRound = entry.context.round
    if (entry.context.phase !== null) currentPhase = entry.context.phase

    if (entry.kind === 'Structure') {
      const key = structureKey(entry)
      const rendered = renderEntryLine(entry, ctx)
      if (key === 'log.round') {
        continue
      }
      if (key === 'log.turn' || key?.startsWith('log.phase.') || key === 'log.scenarioBegins') {
        openSection(rendered || key, entry.seq, currentRound, currentPhase)
      }
      continue
    }

    if (entry.kind === 'Notice') continue

    const text = renderEntryLine(entry, ctx)
    if (!text) continue

    ensureSection(entry)

    // Pick at most one salient child outcome line (e.g. enemy defeated, clues gained)
    let detail: string | undefined
    if (entry.children.length > 0) {
      const childHighlights = entry.children
        .filter(isUsefulMechanicChild)
        .slice(0, 2)
        .map((c) => renderEntryLine(c, ctx))
        .filter((s) => Boolean(s) && s !== text)
      if (childHighlights.length > 0) {
        detail = childHighlights.join('；')
      }
    }

    current!.items.push({
      id: `ent-${entry.seq}-${i}`,
      seq: entry.seq,
      kind: entry.kind,
      tone: entry.tone,
      text,
      detail,
    })
  }

  return sections.filter((s) => s.items.length > 0)
}
