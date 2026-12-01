import labels from '../../frontend/src/locales/zh-cn/log.json' with { type: 'json' }
import { chaosName, list, num, obj, str, tag } from './wire.ts'

export type TurnLog = { id: number; title: string; lines: string[] }

export function turnLog(rows: unknown[], cardName: (code: string) => string) {
  function part(value: unknown): string {
    if (typeof value === 'string') return value
    const { contents } = obj(value)
    switch (tag(value)) {
      case 'LogText': return str(contents)
      case 'LogNumber': return String(num(contents) ?? '')
      case 'LogDelta': return typeof contents === 'number' ? (contents > 0 ? `+${contents}` : String(contents)) : ''
      case 'LogToken': return chaosName(contents)
      case 'LogList': return list(contents).map(part).join('、')
      case 'LogRefPart': {
        const ref = obj(contents)
        const code = str(ref.cardCode)
        if (ref.faceDown) return '未公开的卡牌'
        return (code && cardName(code)) || str(ref.name) || code
      }
      case 'LogI18n': {
        const [key, args] = list(contents)
        const path = str(key).replace(/^log\./, '')
        const label = path.split('.').reduce<unknown>((node, name) => obj(node)[name], labels)
        const vars = obj(args)
        return str(label).split(' | ')[0]?.replace(/\{(\w+)\}/g, (_, name: string) => part(vars[name]))
          || Object.values(vars).map(part).filter(Boolean).join(' · ')
      }
      default: return str(contents)
    }
  }

  const sections: TurnLog[] = []
  const lines: string[] = []
  let title = '牌局准备'
  let section: TurnLog | undefined
  let round: number | null = null
  for (const [index, raw] of rows.entries()) {
    const row = obj(raw)
    const entry = obj(row.contents)
    const structured = tag(row) === 'LogRowStructured'
    const context = obj(entry.context)
    round = num(context.round) ?? round
    const body = list(entry.body)
    const first = body[0]
    const key = tag(first) === 'LogI18n' ? str(list(obj(first).contents)[0]) : ''
    const line = (structured ? body.map(part).join('') : str(raw) || str(list(raw)[0]) || str(list(row.contents)[0]) || str(row.contents)).trim()
    if (!line) continue
    lines.push(line)
    if (entry.kind === 'Structure') {
      if (key === 'log.turn' || key.startsWith('log.phase.') || key === 'log.scenarioBegins' || key === 'log.round') {
        title = line
        section = undefined
      }
      continue
    }
    if (entry.kind === 'Notice' || obj(entry.group).role === 'GroupMember') continue
    if (!section) {
      section = { id: index, title: round ? `第 ${round} 轮 · ${title}` : title, lines: [] }
      sections.push(section)
    }
    section.lines.push(line)
  }
  return { sections: sections.slice(-8).reverse(), lines: lines.slice(-80) }
}
