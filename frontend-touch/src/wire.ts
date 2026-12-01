export type Wire = Record<string, unknown>
export const obj = (value: unknown): Wire =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
export const str = (value: unknown) => typeof value === 'string' ? value : ''
export const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null
export const items = (value: unknown) => Object.values(obj(value)).map(obj)
export const tag = (value: unknown) => str(obj(value).tag) || str(value)
export const text = (value: unknown) => str(value).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')

export type DeckList = { name: string; investigator_code: string; investigator_name: string; slots: Record<string, number> }
export type Deck = { id: string; name: string; url: string | null; list: DeckList }

export function gameData(value: unknown): Wire {
  const game = obj(typeof value === 'string' ? JSON.parse(value) : value)
  if (!str(game.id) || !str(game.name) || num(game.scenarioSteps) === null || !game.question || !game.investigators) {
    throw new Error('服务器返回了无法识别的牌局数据。')
  }
  const mode = obj(game.mode)
  const [campaign, scenario] = list(mode.These)
  return { ...game, campaign: game.campaign ?? mode.This ?? campaign, scenario: game.scenario ?? mode.That ?? scenario }
}

export function continueCampaign(game: Wire): Wire | null {
  function unwrap(step: unknown): Wire | null {
    const data = obj(step)
    if (data.tag === 'ContinueCampaignStep') {
      const next = obj(obj(data.contents).nextStep)
      return str(next.tag) ? next : null
    }
    if (data.tag === 'StandaloneScenarioStep') return unwrap(list(data.contents)[1])
    return null
  }
  const scenario = obj(game.scenario)
  const campaign = obj(game.campaign)
  const step = obj(scenario.campaignStep ?? scenario.step)
  return unwrap(step) ?? unwrap(campaign.step)
    ?? (['ScenarioStep', 'ScenarioStepWithOptions'].includes(str(step.tag)) ? step : null)
    ?? (str(obj(campaign.step).tag) ? obj(campaign.step) : null)
}

export function gameSession(value: unknown) {
  const session = obj(value)
  const playerId = str(session.playerId)
  if (!playerId) throw new Error('没有找到你在牌局中的席位。')
  return { game: gameData(session.game), playerId, solo: session.multiplayerMode === 'Solo', redo: session.redoAvailable === true }
}

export const answer = (choice: number, playerId: string, questionVersion: number) => ({
  tag: 'Answer', contents: { choice, playerId, questionVersion },
})
export const deckAnswer = (deckId: string, playerId: string) => ({
  tag: 'DeckAnswer', deckId, playerId, overlay: null,
})
export const amountAnswer = (payment: boolean, amounts: Record<string, number>, playerId: string, questionVersion: number) => ({
  tag: payment ? 'PaymentAmountsAnswer' : 'AmountsAnswer', contents: { amounts, playerId, questionVersion },
})

export function questionModel(raw: unknown) {
  let q = obj(raw)
  let heading = ''
  let cost = ''
  const cards: string[] = []
  while (['QuestionLabel', 'QuestionWithSource', 'PayCostQuestion'].includes(str(q.tag))) {
    heading ||= str(q.label) || str(q.tooltip)
    if (q.cost) cost = costLabel(q.cost)
    cards.push(...list(q.labelCards).map(str).filter(Boolean))
    if (str(q.card)) cards.push(str(q.card))
    q = obj(q.question)
  }
  const kind = str(q.tag)
  let choices: unknown[] = []
  if (kind === 'Read') {
    const read = obj(q.readChoices)
    choices = ['BasicReadChoicesN', 'BasicReadChoicesUpToN'].includes(str(read.tag)) ? list(list(read.contents)[1]) : list(read.contents)
    cards.push(...list(q.readCards).map(str).filter(Boolean))
  } else if (kind === 'ChooseOneFromEach') choices = list(q.choices).flatMap(list)
  else if (kind === 'ChooseFromCollection') choices = list(q.cardCodes).map((cardCode) => ({ tag: 'CardLabel', cardCode }))
  else if (kind === 'ChooseOneWizard') choices = list(q.wizardChoices).map((choice) => ({ tag: 'Label', label: obj(choice).label }))
  else choices = list(q.choices)
  return { kind, heading: heading || str(q.label), cost, cards, q, choices: choices.map((choice, index) => ({ ...obj(choice), index })) }
}

export function costLabel(value: unknown): string {
  const cost = obj(value)
  const amount = num(cost.contents)
  const labels: Record<string, string> = { ActionCost: '行动', ResourceCost: '资源', ClueCost: '线索', HorrorCost: '恐惧', DamageCost: '伤害', ExhaustCost: '横置', DiscardCost: '弃置' }
  if (cost.tag === 'Free') return ''
  if (['Costs', 'AndCost'].includes(str(cost.tag))) return list(cost.contents).map(costLabel).filter(Boolean).join(' + ')
  const label = labels[str(cost.tag)]
  return label ? `${amount ?? ''}${label}` : ''
}

export function amountsValid(target: unknown, total: number) {
  const t = obj(target)
  const n = num(t.contents)
  if (t.tag === 'AmountOneOf') return list(t.contents).length === 0 || list(t.contents).includes(total)
  if (!n) return true
  if (t.tag === 'TotalAmountTarget') return n === total
  if (t.tag === 'MaxAmountTarget') return total <= n
  if (t.tag === 'MinAmountTarget') return total >= n
  return true
}

export const skills: Record<string, string> = { SkillWillpower: '意志', SkillIntellect: '智力', SkillCombat: '战力', SkillAgility: '敏捷', Willpower: '意志', Intellect: '智力', Combat: '战力', Agility: '敏捷' }
export const chaosLabels: Record<string, string> = { PlusOne: '+1', Zero: '0', Skull: '骷髅', Cultist: '教徒', Tablet: '石板', ElderThing: '古神', AutoFail: '自动失败', ElderSign: '旧印', BlessToken: '祝福', CurseToken: '诅咒', FrostToken: '冰霜' }
export const chaosName = (value: unknown) => {
  const face = tag(value)
  const negative = ['MinusOne', 'MinusTwo', 'MinusThree', 'MinusFour', 'MinusFive', 'MinusSix', 'MinusSeven', 'MinusEight'].indexOf(face)
  return negative < 0 ? (chaosLabels[face] ?? face) : `−${negative + 1}`
}

export function deckUrl(input: string): string {
  if (/^\d+$/.test(input.trim())) return `https://arkhamdb.com/api/public/decklist/${input.trim()}`
  const url = new URL(input.trim())
  const match = /^\/(?:(deck|decklist)(?:\/view)?|api\/public\/(deck|decklist))\/(\d+)(?:\/[^/]+)?\/?$/.exec(url.pathname)
  if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)?arkhamdb\.com$/.test(url.hostname) || !match) {
    throw new Error('请输入 ArkhamDB 的公开牌组链接或牌组编号。')
  }
  return `https://arkhamdb.com/api/public/${match[1] || match[2]}/${match[3]}`
}
