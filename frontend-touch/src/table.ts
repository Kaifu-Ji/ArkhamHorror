import { cardCode, refFor, translatedCard, type CardCatalog, type CardRef } from './cards.ts'
import { choiceMessageTags } from './cardGesture.ts'
import { chaosName, costLabel, items, list, num, obj, skills, str, tag, text, type Wire } from './wire.ts'

export function titleFor(card: CardRef, catalog: CardCatalog) {
  if (card.facedown) return '未公开的卡牌'
  const definition = translatedCard(catalog, card.code)
  return definition?.name || str(obj(card.entity?.name).title) || str(card.entity?.name) || `卡牌 ${card.code}`
}

export function tokensOf(value: unknown): Record<string, number> {
  return Object.fromEntries(list(value).flatMap((entry) => {
    const [token, count] = list(entry)
    const n = num(count)
    return tag(token) && n !== null ? [[tag(token), n]] : []
  }))
}

export function fixedValue(value: unknown): number | null {
  const data = obj(value)
  return num(value) ?? (data.tag === 'Static' ? num(data.contents) : null)
}

export function boardCard(entity: Wire, kind: string): CardRef | null {
  const card = refFor(entity, kind === 'act' || kind === 'agenda' ? str(entity.id) : undefined)
  if (!card) return null
  if (kind === 'location') return { ...card, back: entity.revealed !== true, flippable: true }
  if (kind === 'act') return { ...card, back: str(list(entity.sequence)[1]).toLowerCase() === 'b', flippable: true }
  if (kind === 'agenda') return { ...card, back: entity.flipped === true, flippable: true }
  return card
}

export function statLine(card: CardRef) {
  const e = card.entity ?? {}
  const t = tokensOf(e.tokens)
  const stats: string[] = []
  const add = (label: string, value: unknown, modified?: unknown) => {
    const base = fixedValue(value), live = num(modified)
    if (base !== null) stats.push(`${label} ${base}${live !== null && live !== base ? ` → ${live}` : ''}`)
    else if (live !== null) stats.push(`${label} ${live}`)
  }
  add('意志', e.willpower, e.modifiedWillpower)
  add('智力', e.intellect, e.modifiedIntellect)
  add('战力', e.combat, e.modifiedCombat)
  add('敏捷', e.agility, e.modifiedAgility)
  add('隐藏值', e.shroud, e.modifiedShroud)
  add('战斗值', e.fight, e.modifiedFight)
  add('躲避值', e.evade, e.modifiedEvade)
  add('毁灭阈值', e.printedDoomThreshold, e.modifiedDoomThreshold)
  const health = num(e.modifiedHealth) ?? fixedValue(e.health)
  const sanity = num(e.sanity)
  if (health !== null) stats.push(`伤害 ${t.Damage ?? 0}/${health}`)
  else if (t.Damage) stats.push(`伤害 ${t.Damage}`)
  if (sanity !== null) stats.push(`恐惧 ${t.Horror ?? 0}/${sanity}`)
  else if (t.Horror) stats.push(`恐惧 ${t.Horror}`)
  const labels: Record<string, string> = { Clue: '线索', Resource: '资源', Doom: '毁灭', Charge: '充能', Ammo: '弹药', Supply: '补给', Secret: '秘密', Evidence: '证据' }
  for (const [key, count] of Object.entries(t)) {
    if (key !== 'Damage' && key !== 'Horror') stats.push(`${labels[key] ?? key} ${count}`)
  }
  if (e.exhausted) stats.push('已横置')
  return stats
}

const actionNames: Record<string, string> = {
  Move: '移动', Investigate: '调查', Fight: '战斗', Evade: '躲避', Engage: '交战', Draw: '抽一张牌',
  Resource: '获得 1 资源', Play: '打出卡牌', Resign: '撤退', Parley: '谈判', Explore: '探索',
  DrawCards: '抽一张牌', TakeResources: '获得 1 资源', RunSkillTest: '开始检定', CancelSkillTest: '取消检定',
}
const actionName = (value: unknown) => actionNames[tag(value)] ?? ''
const messageTags: Record<string, string> = {
  EndTurnButton: '结束回合', SkipTriggersButton: '跳过快速窗口', StartSkillTestButton: '抽混乱标记',
  SkillTestApplyResultsButton: '应用结果', Done: '完成', FightLabel: '战斗', FightLabelWithSkill: '战斗',
  EvadeLabel: '躲避', EvadeLabelWithSkill: '躲避', EngageLabel: '交战', ConnectionLabel: '移动',
}
const literalLabels: Record<string, string> = {
  Continue: '继续', Next: '继续', Done: '完成', Setup: '设置', 'Skip triggers': '跳过触发',
  'End turn': '结束回合', 'Draw a card': '抽一张牌', 'Gain a resource': '获得 1 资源',
  Mulligan: '更换起始手牌', 'No Mulligan': '保留起始手牌', 'Keep Hand': '保留手牌',
  doneWithMulligan: '完成更换手牌',
}

export function abilityActions(choice: Wire) {
  const type = obj(obj(choice.ability).type)
  const raw = obj(type.actions)
  return [...list(type.actions), ...list(raw.contents), raw.contents, type.action].map(tag).filter(Boolean)
}

export function mapActionLabel(choice: Wire) {
  const kind = tag(choice)
  const actions = abilityActions(choice)
  const move = kind === 'ConnectionLabel' || choiceMessageTags(choice).some((message) => ['Move', 'MoveAction', 'MoveTo'].includes(message))
  const labels: Record<string, string> = { Move: '移动', Investigate: '调查', Fight: '攻击', Evade: '躲避', Engage: '交战', Resign: '撤退', Parley: '谈判' }
  const direct = /^(Fight|Evade|Engage)Label/.exec(kind)?.[1]
  return labels[direct ?? (move ? 'Move' : actions.find((action) => labels[action]) ?? '')] ?? '操作'
}

function abilityInfo(message: Wire) {
  const ability = obj(message.ability), type = obj(ability.type)
  const actions = [...new Set(abilityActions(message))].map(actionName).filter(Boolean)
  const action = actions.join(' / ')
  const cost = costLabel(type.cost || type.contents)
  return { ability, action, cost }
}

export function findRef(game: Wire, id: string): CardRef | null {
  if (!id) return null
  for (const field of ['investigators', 'locations', 'assets', 'enemies', 'treacheries', 'events', 'acts', 'agendas']) {
    const byId = obj(game[field])
    const entity = obj(byId[id] ?? items(byId).find((entry) => entry.cardId === id))
    if (Object.keys(entity).length) return boardCard(entity, field === 'acts' ? 'act' : field === 'agendas' ? 'agenda' : field === 'locations' ? 'location' : '')
  }
  return refFor(obj(game.cards)[id]) ?? [
    ...items(game.investigators).flatMap((investigator) => list(investigator.hand)),
    ...Object.values(obj(obj(game.skillTest).committedCards)).flatMap(list),
    ...list(game.focusedCards), ...Object.values(obj(game.foundCards)).flatMap(list), game.activeCard,
  ]
    .map((card) => refFor(card)).find((card) => card?.id === id) ?? null
}

function targetIds(value: unknown): string[] {
  const ref = obj(value)
  const contents = list(ref.contents)
  switch (tag(ref)) {
    case 'ProxySource': return [ref.source ?? contents[0], ref.originalSource ?? contents[1]].flatMap(targetIds)
    case 'BothSource': return contents.flatMap(targetIds)
    case 'IndexedSource':
    case 'UseAbilitySource': return targetIds(contents[1])
    case 'AbilitySource': return targetIds(contents[0])
    default: return [value, ref.contents, ref.cardId, ref.locationId, ref.investigatorId, ref.assetId].map(str).filter(Boolean)
  }
}

export function choiceCard(choice: Wire, game: Wire): CardRef | null {
  const ability = obj(choice.ability)
  const codeTarget = [choice.target, ability.source].find((target) => ['CardCodeTarget', 'CardCodeSource'].includes(tag(target)))
  const code = cardCode(str(choice.cardCode) || str(obj(codeTarget).contents))
  if (code) return { code, id: code, flippable: choice.flippable === true }
  for (const id of [choice.target, choice.component, choice.enemyId, choice.enemy, ability.source].flatMap(targetIds)) {
    const ref = findRef(game, id)
    if (ref) return ref
  }
  if (tag(choice) === 'GridLabel' || tag(choice) === 'ConnectionLabel') {
    const location = items(game.locations).find((entry) => tag(choice) === 'GridLabel'
      ? entry.label === choice.gridLabel : tag(entry.symbol) === tag(choice.connection) && tag(choice.connection))
    if (location) return boardCard(location, 'location')
  }
  if (!Object.keys(ability).length) return findRef(game, str(choice.investigatorId))
  return null
}

export function sameChoiceCard(target: CardRef | null, card: CardRef) {
  return target !== null && (target.id === card.id || target.id === card.entity?.id
    || (target.id === target.code && target.code === card.code))
}

export function choiceLabel(choice: Wire, game: Wire, catalog: CardCatalog, tr: (key: string) => string) {
  const kind = str(choice.tag)
  const target = choiceCard(choice, game)
  const title = target ? titleFor(target, catalog) : ''
  const messages = list(choice.messages).map(obj)
  const msgTags = choiceMessageTags(choice)
  if (title && msgTags.some((name) => name.includes('Mulligan'))) return `更换起手牌 · ${title}`
  if (title && msgTags.some((name) => /DiscardCard|DiscardFromHand/.test(name))) return `弃置 · ${title}`
  if (msgTags.some((name) => /UncommitCard|UncommitSkill/.test(name))) return `撤回投入 · ${title}`
  if (msgTags.some((name) => /CommitCard|CommitSkill/.test(name))) return `投入检定 · ${title}`
  if (msgTags.some((name) => /PlayCard/.test(name))) {
    const printed = target ? translatedCard(catalog, target.code)?.cost : undefined
    return `打出 · ${title}${printed === undefined ? '' : `（印刷费用 ${printed}）`}`
  }
  if (messageTags[kind]) return title && /Fight|Evade|Engage|Connection/.test(kind) ? `${messageTags[kind]} · ${title}` : messageTags[kind]
  if (kind.includes('SkillLabel')) return skills[tag(choice.skillType)] || '选择技能'
  if (kind === 'ChaosTokenLabel') return chaosName(choice.face)
  const label = str(choice.label)
  if (label) return literalLabels[label] || tr(label)
  if (kind === 'AbilityLabel') {
    const { ability, action, cost } = abilityInfo(choice)
    const tooltip = str(ability.tooltip)
    const localized = tooltip ? tr(tooltip) : ''
    return `${action || (localized && localized !== tooltip ? localized : '') || '启动能力'}${title ? ` · ${title}` : ''}${cost ? `（${cost}）` : ''}`
  }
  const described = messages.map(actionName).find(Boolean)
  const token = str(obj(choice.component).tokenType)
  if (title && ['DamageToken', 'HorrorToken'].includes(token)) return `分配给${title}`
  return described || title || `选项 ${Number(choice.index) + 1} · ${kind || '未识别'}`
}

export function localizedParagraphs(flavor: unknown, tr: (key: string) => string) {
  function entry(value: unknown): string[] {
    const e = obj(value)
    if (e.tag === 'CardEntry' || e.tag === 'EntrySplit') return []
    if (str(e.text)) return [tr(str(e.text))]
    if (str(e.key)) return [tr(str(e.key)).replace(/\{(\w+)\}/g, (original, key) => {
      const val = obj(e.variables)[key]
      return str(val) || num(val)?.toString() || original
    })]
    return [...list(e.entries).flatMap(entry), ...list(e.list).flatMap(entry), ...list(e.nested).flatMap(entry), ...entryIfPresent(e.entry)]
  }
  function entryIfPresent(value: unknown) { return value ? entry(value) : [] }
  return list(obj(flavor).body).flatMap(entry).map((paragraph) => text(paragraph).replace(/\*/g, '').trim()).filter(Boolean)
}

export function logLine(value: unknown): string {
  if (typeof value === 'string') return text(value)
  const e = obj(value)
  if (str(e.text) || str(e.message)) return text(e.text || e.message)
  if (Array.isArray(e.parts)) return e.parts.map(logLine).join('')
  if (Array.isArray(e.contents)) return e.contents.map(logLine).join(' ')
  return str(e.name) || str(e.label) || str(e.contents)
}
