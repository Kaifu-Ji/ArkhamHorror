import { obj, str, text, type Wire } from './wire.ts'

export type CardDefinition = {
  code: string
  name: string
  subname?: string
  type_name?: string
  type_code?: string
  traits?: string
  text?: string
  back_text?: string
  back_name?: string
  back_flavor?: string
  flavor?: string
  double_sided?: boolean
  cost?: number
}
export type CardCatalog = ReadonlyMap<string, CardDefinition>
export type CardRef = { code: string; id: string; back?: boolean; flippable?: boolean; art?: string; facedown?: boolean; entity?: Wire }

export const cardCode = (code: string) => code.replace(/^c(?=\d)/, '')
export function translatedCard(catalog: CardCatalog, code: string) {
  const canonical = cardCode(code)
  return catalog.get(canonical) ?? (/^\d{5}b$/.test(canonical) ? catalog.get(canonical.slice(0, -1)) : undefined)
}

export function cardImages(code: string, back = false, art?: string): string[] {
  const image = cardCode(art || code)
  if (!/^[\da-z_-]+$/i.test(image)) return []
  const file = `${image}${back && !image.endsWith('b') ? 'b' : ''}.avif`
  return [
    `/local-zh-cards/${file}`,
    `https://assets.arkhamhorror.app/img/arkham/zh/cards/${file}`,
    `https://assets.arkhamhorror.app/img/arkham/cards/${file}`,
  ]
}

export function refFor(value: unknown, codeOverride?: string): CardRef | null {
  let entity = obj(value)
  while (['PlayerCard', 'EncounterCard', 'VengeanceCard'].includes(str(entity.tag))) entity = obj(entity.contents)
  const code = codeOverride || str(entity.cardCode)
  if (!code) return null
  return {
    code: cardCode(code), id: str(entity.cardId) || str(entity.id) || code,
    art: str(entity.art), back: entity.isFlipped === true || code.endsWith('b'),
    facedown: entity.facedown === true, entity,
  }
}

const icons: Record<string, [string, string]> = {
  action: ['◆', '行动'], reaction: ['↻', '反应'], fast: ['⚡', '快速'], elder_sign: ['✶', '旧印'],
  intellect: ['◇', '智力'], willpower: ['◈', '意志'], combat: ['⚔', '战力'], agility: ['➶', '敏捷'],
  wild: ['✦', '万能'], free: ['⚡', '快速'], skull: ['☠', '骷髅'], cultist: ['♙', '教徒'], tablet: ['▤', '石板'],
  elder_thing: ['✷', '古神'], auto_fail: ['×', '自动失败'], bless: ['✧', '祝福'], curse: ['✕', '诅咒'],
}
export function cardText(value: unknown) {
  return text(value).split(/(\[[a-z_]+\])/gi).filter(Boolean).map((part) => {
    const icon = icons[part.slice(1, -1).toLowerCase()]
    return part.startsWith('[') && icon ? { text: icon[0], label: icon[1] } : { text: part }
  })
}
