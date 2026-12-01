<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import scenarioNames from '../../frontend/src/locales/zh-cn/scenarioNames.json'
import campaignNames from '../../frontend/src/locales/zh-cn/campaignNames.json'
import baseLabels from '../../frontend/src/locales/zh-cn/base.json'
import choiceLabels from '../../frontend/src/locales/zh-cn/label.json'
import { STARTER_DECKS } from '../../frontend/src/arkham/data/starterDecks'
import type { AiSessionStatus } from '../../frontend/src/arkham/aiTeammateApi'
import { api, messageFor, openLive } from './api'
import { cardCode, cardText, refFor, translatedCard, type CardCatalog, type CardRef } from './cards'
import { boardCard, choiceCard, choiceLabel, findRef, fixedValue, localizedParagraphs, logLine, mapActionLabel, sameChoiceCard, statLine, titleFor, tokensOf } from './table'
import { amountAnswer, amountsValid, answer, chaosName, continueCampaign, deckAnswer, gameData, gameSession, items, list, num, obj, questionModel, skills, str, tag, type Deck, type Wire } from './wire'
import CardArt from './CardArt.vue'
import AiDrawer from './AiDrawer.vue'
import TableMap from './TableMap.vue'
import TrayCard from './TrayCard.vue'
import GearCard from './GearCard.vue'
import { choiceMessageTags, dropLabels, dropZone, fanPose, selectable } from './cardGesture'
import { equipmentSlots } from './equipment'
import { cardKeywords } from './glossary'
import { turnLog } from './turnLog'

const props = defineProps<{ gameId: string; token: string; catalog: CardCatalog; decks: Deck[] }>()
defineEmits<{ home: [] }>()
const path = `arkham/games/${encodeURIComponent(props.gameId)}`
const game = shallowRef<Wire>()
const serverSeat = ref('')
const manualSeat = ref('')
const solo = ref(false)
const redo = ref(false)
const connection = ref<'connecting' | 'live' | 'retry'>('connecting')
const pending = ref(false)
const error = ref('')
const additions = ref<string[]>([])
const dialog = ref<HTMLDialogElement>()
const actionPopover = ref<HTMLElement>()
const aiStatus = shallowRef<AiSessionStatus | null>(null)
let backdropPressed = false
const panel = ref<'card' | 'read' | 'chaos' | 'log' | 'menu' | 'ai' | 'discard' | 'victory'>('menu')
const inspected = shallowRef<CardRef>()
const flipped = ref(false)
const keyword = ref('')
const localeError = ref('')
const baseLocale = { ...baseLabels, label: choiceLabels }
const locale = shallowRef<Record<string, unknown>>(baseLocale)
const amounts = ref<Record<string, number>>({})
const showDecisions = ref(false)
const quick = shallowRef<{ card: CardRef; x: number; y: number; anchor?: HTMLElement }>()
const drag = shallowRef<{ card: CardRef; x: number; y: number; question: string }>()
let stop: (() => void) | undefined
let alive = true
let liveVersion = 0
let loading: Promise<void> | undefined

const board = computed(() => game.value ?? {})
const investigators = computed(() => items(board.value.investigators))
const questions = computed(() => obj(board.value.question))
const playerId = computed(() => {
  if (!solo.value) return serverSeat.value
  if (manualSeat.value) return manualSeat.value
  const active = str(board.value.activePlayerId)
  return (questions.value[active] ? active : '') || Object.keys(questions.value)[0] || manualSeat.value || serverSeat.value
})
const active = computed(() => investigators.value.find((i) => i.playerId === (playerId.value || manualSeat.value))
  ?? investigators.value.find((i) => i.playerId === playerId.value) ?? investigators.value[0])
const investigatorCard = computed(() => boardCard(active.value ?? {}, 'investigator'))
const activeTokens = computed(() => tokensOf(active.value?.tokens))
const scenario = computed(() => obj(board.value.scenario))
const campaign = computed(() => obj(board.value.campaign))
const q = computed(() => questionModel(questions.value[playerId.value]))
const chooseDeck = computed(() => ['ChooseDeck', 'ChooseJoinDeck', 'ChooseUpgradeDeck'].includes(q.value.kind))
const unavailableInvestigators = computed(() => [
  ...list(q.value.q.usedInvestigators), ...(q.value.kind === 'ChooseUpgradeDeck' ? [] : investigators.value.map((i) => i.cardCode)),
].map((code) => cardCode(str(code))))
const availableDecks = computed(() => props.decks.filter((deck) => !unavailableInvestigators.value.includes(cardCode(deck.list.investigator_code))))
const availableStarters = computed(() => q.value.kind === 'ChooseUpgradeDeck' ? [] : STARTER_DECKS.filter((deck) => !unavailableInvestigators.value.includes(deck.investigatorCode)))
const amountQuestion = computed(() => q.value.kind === 'ChooseAmounts' || q.value.kind === 'ChoosePaymentAmounts')
const isPayment = computed(() => q.value.kind === 'ChoosePaymentAmounts')
const amountFields = computed(() => list(isPayment.value ? q.value.q.paymentAmountChoices : q.value.q.amountChoices).map(obj))
const total = computed(() => Object.values(amounts.value).reduce((sum, amount) => sum + amount, 0))
const amountOkay = computed(() => amountFields.value.every((field) => {
  const amount = amounts.value[str(field.choiceId)]
  return Number.isInteger(amount) && amount >= (num(field.minBound) ?? 0) && amount <= (num(field.maxBound) ?? 0)
}) && amountsValid(isPayment.value ? q.value.q.paymentAmountTargetValue : q.value.q.amountTargetValue, total.value))

const chapters = computed(() => (['agendas', 'acts'] as const).flatMap((field) => items(board.value[field]).flatMap((entry) => {
  const card = boardCard(entry, field === 'acts' ? 'act' : 'agenda')
  return card ? [{ card, entry, label: field === 'acts' ? '场景' : '密谋', kind: field }] : []
})))
const reference = computed<CardRef | null>(() => {
  const code = str(scenario.value.reference)
  return code ? { id: code, code, back: code.endsWith('b'), flippable: true } : null
})
const test = computed(() => obj(board.value.skillTest))
const testValue = computed(() => num(test.value.modifiedSkillValue) ?? num(obj(test.value.valueBreakdown).skillValue))
const testDifficulty = computed(() => num(test.value.modifiedDifficulty) ?? num(obj(test.value.valueBreakdown).difficulty))
const margin = computed(() => testValue.value !== null && testDifficulty.value !== null ? testValue.value - testDifficulty.value : null)
const chaos = computed(() => list(obj(scenario.value.chaosBag).chaosTokens).map((token) => obj(token).face || token).map(chaosName))
const chaosCounts = computed(() => Object.entries(chaos.value.reduce<Record<string, number>>((acc, face) => {
  acc[face] = (acc[face] ?? 0) + 1
  return acc
}, {})))
const odds = computed(() => {
  const breakdown = obj(test.value.valueBreakdown)
  const faces = list(breakdown.tokens).map(obj)
  const strategy = obj(test.value.revealStrategy)
  if (!faces.length || (strategy.tag && (strategy.tag !== 'Reveal' || strategy.contents !== 1)) || faces.some((face) => face.revealsAnother)) return null
  const skill = num(breakdown.skillValue), difficulty = num(breakdown.difficulty)
  if (skill === null || difficulty === null) return null
  let success = 0, known = 0, count = 0
  for (const face of faces) {
    const n = num(face.count) ?? 0
    const value = num(face.value)
    count += n
    if (face.autoFail) { known += n; continue }
    if (face.autoSuccess) { known += n; success += n; continue }
    if (value === null) continue
    known += n
    const difference = Math.max(0, skill + value) - difficulty
    if (difference >= (breakdown.failTies ? 1 : 0) && !list(breakdown.autoFailIfSucceedByAtLeast).some((cap) => typeof cap === 'number' && difference >= cap)) success += n
  }
  return count && known === count ? Math.round(success / count * 100) : null
})
function refs(values: unknown[]) { return values.flatMap((card) => { const result = refFor(card); return result ? [result] : [] }) }
const revealed = computed(() => [...list(test.value.revealedChaosTokens), ...list(board.value.focusedChaosTokens)]
  .map((token) => chaosName(obj(token).face || token)).filter((face, index, all) => all.indexOf(face) === index))
const committed = computed(() => refs(Object.values(obj(test.value.committedCards)).flatMap(list)))
const focused = computed(() => refs([...list(board.value.focusedCards), ...Object.values(obj(board.value.foundCards)).flatMap(list), board.value.activeCard]))
const decisionCards = computed(() => [...q.value.cards.map((code) => ({ id: cardCode(code), code: cardCode(code) })), ...focused.value])
const tray = computed(() => refs(list(active.value?.hand)))
const discard = computed(() => refs(list(active.value?.discard)))
const victory = computed(() => refs(list(scenario.value.victoryDisplay)))
const toCards = (ids: string[]) => ids.flatMap((id) => findRef(board.value, id) ?? [])
const equipment = computed(() => equipmentSlots(active.value?.slots).map((slot) => ({ ...slot, cards: toCards(slot.assets) })))
const extraAssets = computed(() => {
  const slotted = new Set(equipment.value.flatMap((slot) => slot.assets))
  return toCards([...list(active.value?.assets), ...list(active.value?.events)].map(str).filter((id) => !slotted.has(id)))
})
const threats = computed(() => toCards([...list(active.value?.treacheries), ...list(active.value?.engagedEnemies)].map(str)))
const roster = computed(() => investigators.value.flatMap((investigator) => {
  const card = boardCard(investigator, 'investigator')
  if (!card) return []
  return [{ investigator, card, tokens: tokensOf(investigator.tokens), ai: aiStatus.value?.playerId === investigator.playerId }]
}))
const attributes = computed(() => ([
  ['意志', 'willpower', 'modifiedWillpower'], ['智力', 'intellect', 'modifiedIntellect'],
  ['战力', 'combat', 'modifiedCombat'], ['敏捷', 'agility', 'modifiedAgility'],
] as const).map(([label, printed, modified]) => {
  const base = num(active.value?.[printed]), live = num(active.value?.[modified])
  return { label, value: live ?? base, modified: live !== null && live !== base }
}))

const scenarioLabels: Record<string, string> = scenarioNames
const campaignLabels: Record<string, string> = campaignNames
const phases: Record<string, string> = { CampaignPhase: '战役准备', InvestigationPhase: '调查阶段', EnemyPhase: '敌人阶段', UpkeepPhase: '维持阶段', MythosPhase: '神话阶段' }
const title = computed(() => scenarioLabels[cardCode(str(scenario.value.id))] || campaignLabels[str(campaign.value.id)] || str(board.value.name))
const continuation = computed(() => continueCampaign(board.value))
const agenda = computed(() => items(board.value.agendas)[0])
const doomLimit = computed(() => num(agenda.value?.modifiedDoomThreshold) ?? num(agenda.value?.printedDoomThreshold))
const totalDoom = computed(() => num(board.value.totalDoom) ?? 0)
const actCost = computed(() => {
  const cost = obj(items(board.value.acts)[0]?.advanceCost)
  const value = tag(cost) === 'ClueCost' ? cost.contents : ['GroupClueCost', 'SameLocationGroupClueCost'].includes(tag(cost)) ? list(cost.contents)[0] : null
  const gameValue = obj(value)
  return fixedValue(value) ?? (tag(value) === 'PerPlayer' ? (num(gameValue.contents) ?? 0) * investigators.value.length : null)
})
const teamClues = computed(() => investigators.value.reduce((sum, investigator) => sum + (tokensOf(investigator.tokens).Clue ?? 0), 0))
const legacyUrl = computed(() => `${(import.meta.env.VITE_LEGACY_URL || (import.meta.env.BASE_URL === '/' ? `${location.protocol}//${location.hostname}:3030` : location.origin)).replace(/\/$/, '')}/#/games/${props.gameId}`)
const inviteUrl = computed(() => new URL(`${import.meta.env.BASE_URL}#/join/${props.gameId}`, location.origin).href)
const transcript = computed(() => turnLog(list(board.value.log), (code) => translatedCard(props.catalog, code)?.name ?? ''))
const round = computed(() => num(scenario.value.turn) ?? num(board.value.round))
const log = computed(() => [...transcript.value.lines, ...additions.value].filter(Boolean).slice(-80).reverse())
const story = computed(() => localizedParagraphs(q.value.q.flavorText, translate))
const storyTitle = computed(() => translate(str(obj(q.value.q.flavorText).title)) || '调查记录')
const choices = computed(() => q.value.choices.map((choice) => ({
  ...choice, raw: obj(choice), title: choiceLabel(choice, board.value, props.catalog, translate), card: choiceCard(choice, board.value), kind: tag(choice), tooltip: str(obj(choice).tooltip),
})))
const skillChoices = computed(() => choices.value.filter((choice) => ['StartSkillTestButton', 'SkillTestApplyResultsButton'].includes(choice.kind)))
const quickChoice = computed(() => choices.value.find((choice) => ['EndTurnButton', 'SkipTriggersButton'].includes(choice.kind)))
const mulliganDone = computed(() => choices.value.find((choice) => str(choice.raw.label).endsWith('doneWithMulligan') || choiceMessageTags(choice).includes('FinishedWithMulligan')))
const drawChoice = computed(() => choices.value.find((choice) => tag(choice.raw.component) === 'InvestigatorDeckComponent'
  && choiceMessageTags(choice).some((message) => message.startsWith('Draw'))))
const encounterChoice = computed(() => choices.value.find((choice) => tag(choice.raw.target) === 'EncounterDeckTarget' && selectable(choice)))
const resourceChoice = computed(() => ordinaryWindow.value ? choices.value.find((choice) =>
  choiceMessageTags(choice).includes('TakeResources') && selectable(choice)) : undefined)
const questionKey = computed(() => `${board.value.scenarioSteps}:${playerId.value}:${JSON.stringify(questions.value[playerId.value])}`)
const ordinaryWindow = computed(() => Boolean(['PlayerWindowChooseOne', 'WindowChooseOne'].includes(q.value.kind)
  && !q.value.heading && !q.value.cost && !test.value.id && active.value && !q.value.cards.length && !focused.value.length))
const mapActions = computed(() => {
  const actions = new Map<string, { index: number; label: string }[]>()
  for (const entity of [...items(board.value.locations), ...items(board.value.enemies)]) {
    const card = boardCard(entity, '')
    if (!card) continue
    const matching = choicesFor(card)
    if (matching.length) actions.set(card.id, matching.map((choice) => ({ index: choice.index, label: mapActionLabel(choice) })))
  }
  return actions
})
const inlineSkill = computed(() => Boolean(test.value.id && !q.value.heading && !q.value.cost && !focused.value.length && !q.value.cards.length
  && choiceRows.value.every((choice) => !selectable(choice) || [...tray.value, ...committed.value].some((card) => sameChoiceCard(choice.card, card)))))
const compactDecision = computed(() => !showDecisions.value && (ordinaryWindow.value || inlineSkill.value || Boolean(mulliganDone.value) || Boolean(encounterChoice.value) || !q.value.kind))
const choiceRows = computed(() => choices.value.filter((choice) => choice !== quickChoice.value && !skillChoices.value.includes(choice)))
const supplyOptions = computed(() => q.value.kind === 'PickSupplies' ? choices.value.filter((choice) => choice.index !== 0) : [])
const supplyCounts = computed(() => [...list(q.value.q.chosenSupplies).reduce<Map<string, number>>((acc, item) => {
  const name = str(item); if (name) acc.set(name, (acc.get(name) ?? 0) + 1)
  return acc
}, new Map())])
function supplyName(name: string) {
  const key = `theForgottenAge.supplies.${name.charAt(0).toLowerCase()}${name.slice(1)}.name`
  const translated = translate(key)
  return translated === key ? name : translated
}
const liveInspected = computed(() => {
  const card = inspected.value
  if (!card) return undefined
  const live = findRef(board.value, card.id)
  return live && live.code === card.code ? { ...card, entity: live.entity } : card
})
const inspectorCard = computed(() => liveInspected.value && { ...liveInspected.value, back: flipped.value })
const definition = computed(() => inspectorCard.value ? translatedCard(props.catalog, inspectorCard.value.code) : undefined)
const inspectorTitle = computed(() => inspectorCard.value ? (flipped.value && !inspectorCard.value.facedown && definition.value?.back_name || titleFor(inspectorCard.value, props.catalog)) : '')
const keywords = computed(() => inspectorCard.value?.facedown ? [] : cardKeywords((flipped.value ? definition.value?.back_text : definition.value?.text) ?? ''))
const keywordDescription = computed(() => keywords.value.find(({ name }) => name === keyword.value)?.description)
watch([inspected, flipped], () => { keyword.value = '' })
const inspectorChoices = computed(() => liveInspected.value ? choicesFor(liveInspected.value) : [])
const quickChoices = computed(() => quick.value ? choicesFor(quick.value.card) : [])
const dropPrompt = computed(() => {
  const card = drag.value?.card
  if (!card) return ''
  return [...new Set(choicesFor(card).map((choice) => dropLabels[dropZone(choice, cardType(card))]))].join(' / ')
})
const cardType = (card: CardRef) => card.facedown ? undefined : translatedCard(props.catalog, card.code)?.type_code
function choicesFor(card: CardRef) {
  return card.facedown ? [] : choices.value.filter((choice) => selectable(choice) && sameChoiceCard(choice.card, card))
}
function gearStats(card: CardRef) {
  const tokens = tokensOf(card.entity?.tokens)
  return [...(['Charge', 'Ammo', 'Supply', 'Damage', 'Horror'] as const).flatMap((token, index) => token in tokens ? [`${['充能', '弹药', '补给', '伤害', '恐惧'][index]} ${tokens[token]}`] : []),
    ...(card.entity?.exhausted ? ['横置'] : [])].join(' · ')
}
function dragCard(card: CardRef, point: { x: number; y: number }) {
  if (!drag.value && (pending.value || !choicesFor(card).length)) return
  if (drag.value && drag.value.card.id !== card.id) return
  drag.value = { card, ...point, question: drag.value?.question ?? questionKey.value }
}
function cancelDrag() { drag.value = undefined }
function dropCard(point: { x: number; y: number }) {
  const current = drag.value
  cancelDrag()
  if (!current || current.question !== questionKey.value) return
  if (pending.value || !document.elementFromPoint(point.x, point.y)?.closest('[data-drop-zone]')) return
  const options = choicesFor(current.card)
  if (options.length === 1) void choose(options[0].index)
  else if (options.length > 1) openQuick(current.card, point)
}
watch(questionKey, () => { cancelDrag(); quick.value = undefined })
watch(ordinaryWindow, (ordinary) => { if (ordinary) showDecisions.value = false })

function translate(input: string): string {
  const assignment = /^Assign (\d+) (damage|horror)$/i.exec(input)
  if (assignment) return `分配 ${assignment[1]} 点${assignment[2].toLowerCase() === 'damage' ? '伤害' : '恐惧'}`
  const direct = str(locale.value[input])
  if (direct) return direct
  return input.replace(/(?:\$|@:)([A-Za-z][\w-]*(?:\.[\w-]+)*)|\b([A-Za-z][\w-]*(?:\.[\w-]+)+)/g, (original, explicit: string | undefined, implicit: string | undefined) => {
    let value: unknown = locale.value
    for (const key of (explicit || implicit || '').split('.')) value = obj(value)[key]
    return str(value) || original
  })
}
const localeCache = new Map<string, Promise<unknown>>()
let knownLocales: Promise<Set<string>> | undefined
function localeIndex() {
  knownLocales ??= fetch('/touch-locale-index.json').then(async (response) => {
    if (!response.ok) throw new Error(`中文剧情索引未加载 (${response.status})`)
    return new Set(list(await response.json()).map(str))
  }).catch((issue) => { knownLocales = undefined; throw issue })
  return knownLocales
}
async function loadLocale(file: string, known: Set<string>) {
  if (!known.has(file)) return {}
  let pending = localeCache.get(file)
  if (!pending) {
    pending = fetch(`/touch-locale/${file}`).then((response) => {
      if (!response.ok) throw new Error(`中文剧情资料未加载 (${response.status})`)
      return response.json()
    }).catch((issue) => { localeCache.delete(file); throw issue })
    localeCache.set(file, pending)
  }
  return pending
}
watch(() => JSON.stringify([q.value.heading, q.value.q.flavorText, q.value.choices, q.value.kind === 'PickSupplies' ? '$theForgottenAge.supplies.chosen' : '']), async (raw, _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  const scopes = new Map<string, Set<string>>()
  for (const [, path] of raw.matchAll(/\$?([A-Za-z][\w-]*(?:\.[\w-]+)+)/g)) {
    const [root, next] = path.split('.')
    if (!scopes.has(root)) scopes.set(root, new Set())
    scopes.get(root)?.add(next)
  }
  try {
    const known = scopes.size ? await localeIndex() : new Set<string>()
    const result = await Promise.all([...scopes].map(async ([root, children]) => {
      const base = { ...obj(await loadLocale(`${root}.json`, known)), ...obj(await loadLocale(`${root}/base.json`, known)) }
      const nested = await Promise.all([...children].map(async (child) => [child, await loadLocale(`${root}/scenarios/${child}.json`, known)] as const))
      for (const [child, value] of nested) if (Object.keys(obj(value)).length) base[child] = value
      return [root, base]
    }))
    if (current) { locale.value = { ...baseLocale, ...Object.fromEntries(result.filter(([, value]) => Object.keys(value).length)) }; localeError.value = '' }
  } catch (issue) { if (current) localeError.value = messageFor(issue) }
}, { immediate: true })

watch(() => `${board.value.scenarioSteps}:${playerId.value}`, () => {
  amounts.value = Object.fromEntries(amountFields.value.map((field) => [str(field.choiceId), num(field.minBound) ?? 0]))
  if (q.value.kind === 'Read') void show('read')
  else if (panel.value === 'read') dialog.value?.close()
})
async function show(next: typeof panel.value) {
  quick.value = undefined
  backdropPressed = false
  panel.value = next
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
}
function inspect(card: CardRef) { inspected.value = card; flipped.value = card.back === true; void show('card') }
function openQuick(card: CardRef, source: HTMLElement | { x: number; y: number }) {
  if (!choicesFor(card).length) return inspect(card)
  let anchor: HTMLElement | undefined
  let point: { x: number; y: number }
  if (source instanceof HTMLElement) {
    anchor = source
    const rect = anchor.getBoundingClientRect()
    point = { x: rect.left + rect.width / 2, y: rect.top }
  } else point = source
  quick.value = { card, ...point, anchor }
  void nextTick(() => {
    const popup = actionPopover.value
    if (!popup || !quick.value) return
    const { width, height } = popup.getBoundingClientRect()
    popup.style.left = `${Math.max(8, Math.min(quick.value.x - width / 2, innerWidth - width - 8))}px`
    popup.style.top = `${Math.max(8, Math.min(quick.value.y - height - 10, innerHeight - height - 8))}px`
    popup.querySelector('button')?.focus({ preventScroll: true })
  })
}
function closeQuick() {
  quick.value?.anchor?.focus({ preventScroll: true })
  quick.value = undefined
}
function selectSeat(seat: typeof roster.value[number]) {
  if (seat.ai) return show('ai')
  if (solo.value) manualSeat.value = str(seat.investigator.playerId)
  else inspect(seat.card)
}
function resync() {
  if (loading) return loading
  const version = liveVersion
  loading = (async () => {
    try {
      const data = gameSession(await api(path, props.token))
      if (!alive || liveVersion !== version) return
      game.value = data.game; serverSeat.value = data.playerId; solo.value = data.solo; redo.value = data.redo
    } catch (issue) { if (alive) error.value = messageFor(issue) }
    finally { loading = undefined }
  })()
  return loading
}
function receive(message: Wire) {
  if (message.tag === 'GameUpdate') {
    game.value = gameData(message.contents); liveVersion++; additions.value = []
  } else if (message.tag === 'GameMessage') additions.value = [...additions.value.slice(-79), logLine(message.contents)]
  else if (message.tag === 'RedoAvailable') redo.value = message.contents === true
  else if (message.tag === 'GameError') error.value = str(message.contents) || '服务器无法处理此决定。'
}
async function request(payload: unknown, suffix = '') {
  if (pending.value || !alive) return
  pending.value = true; error.value = ''
  try {
    await api(`${path}${suffix}`, props.token, 'PUT', payload)
    // A broadcast during an answer can describe an intermediate state before
    // the backend parks this seat's next question on the committed snapshot.
    if (loading) await loading
    if (alive) await resync()
  } catch (issue) { if (alive) error.value = messageFor(issue) }
  finally { if (alive) pending.value = false }
}
function choose(index: number) {
  const version = num(board.value.scenarioSteps)
  if (version === null || !playerId.value || !choices.value.some((choice) => choice.index === index && selectable(choice))) return
  quick.value = undefined
  if (panel.value === 'card') dialog.value?.close()
  return request(answer(index, playerId.value, version))
}
function submitAmounts() {
  const version = num(board.value.scenarioSteps)
  if (version !== null && amountOkay.value) return request(amountAnswer(isPayment.value, amounts.value, playerId.value, version))
}
async function copyInvite() {
  try {
    await navigator.clipboard.writeText(inviteUrl.value)
  } catch (issue) { error.value = `${messageFor(issue)} 请手动复制牌局链接。` }
}
function wake() { if (document.visibilityState === 'visible') void resync() }
onMounted(async () => {
  await resync()
  if (!alive) return
  stop = openLive(props.gameId, props.token, receive, (state) => { connection.value = state }, () => { void resync() })
  document.addEventListener('visibilitychange', wake)
})
onUnmounted(() => { alive = false; stop?.(); document.removeEventListener('visibilitychange', wake) })
</script>

<template>
  <div v-if="!game" class="center-state">
    <p v-if="error" class="error" role="alert">{{ error }}</p><p v-else role="status">正在布置调查桌…</p>
    <div class="row"><button @click="$emit('home')">返回大厅</button><button v-if="error" @click="resync">重新连接</button></div>
  </div>
  <main v-else class="table-shell">
    <header class="table-top">
      <button class="quiet table-home" aria-label="返回大厅" @click="$emit('home')"><img src="/seal.svg" alt=""><span>大厅</span></button>
      <div class="table-title"><h1>{{ title || game.name }}</h1><p><span class="connection-dot" :class="connection"></span>{{ connection === 'live' ? '已连接' : connection === 'retry' ? '正在重连' : '连接中' }} <span v-if="round !== null">· 第 {{ round }} 轮</span> · {{ phases[tag(game.phase)] || '牌局准备' }}</p></div>
      <div class="chapter-strip">
        <button v-for="chapter in chapters" :key="chapter.card.id" class="chapter" :class="chapter.kind" @click="inspect(chapter.card)">
          <CardArt :card="chapter.card" :name="titleFor(chapter.card, catalog)" />
          <span class="chapter-copy">{{ chapter.label }} · {{ titleFor(chapter.card, catalog) }}
            <small v-if="chapter.kind === 'agendas'">毁灭 {{ totalDoom }}<template v-if="doomLimit !== null"> / {{ doomLimit }}</template>
              <span v-if="doomLimit !== null && doomLimit <= 14" class="doom-dots" aria-hidden="true"><i v-for="dot in Math.max(0, doomLimit)" :key="dot" :class="{ filled: dot <= totalDoom }" /></span>
            </small>
            <small v-else>线索 {{ teamClues }}<template v-if="actCost !== null"> / {{ actCost }}</template> · 查看目标</small>
          </span>
        </button>
      </div>
      <div class="table-tools">
        <button aria-label="撤回一步" :disabled="pending || (num(game.scenarioSteps) ?? 0) < 1" @click="request(undefined, '/undo')">↶ <span>撤回</span></button>
        <button class="quiet" @click="show('chaos')">混乱袋</button>
        <button class="quiet" @click="show('log')">日志</button>
        <button class="quiet" @click="show('menu')">菜单</button>
      </div>
      <nav class="seat-strip" aria-label="调查员席位">
        <button v-for="seat in roster" :key="seat.card.id" class="seat" :class="{ 'seat-active': game.activePlayerId === seat.investigator.playerId || game.turnPlayerInvestigatorId === seat.investigator.id, 'seat-thinking': seat.ai && ['thinking_l1', 'planning_l2'].includes(aiStatus?.activity ?? '') }" @click="selectSeat(seat)">
          <CardArt :card="seat.card" :name="titleFor(seat.card, catalog)" type="investigator" crop eager />
          <span>{{ titleFor(seat.card, catalog) }}<small><b class="damage">{{ seat.tokens.Damage ?? 0 }}/{{ seat.investigator.health ?? '—' }}</b> <b class="horror">{{ seat.tokens.Horror ?? 0 }}/{{ seat.investigator.sanity ?? '—' }}</b><b v-if="list(seat.investigator.engagedEnemies).length"> ⚔{{ list(seat.investigator.engagedEnemies).length }}</b><b v-if="seat.ai"> · AI</b></small></span>
        </button>
        <button v-if="!roster.some((seat) => seat.ai)" class="seat ai-seat" @click="show('ai')">＋ AI 队友</button>
      </nav>
    </header>
    <p v-if="error" class="table-error error" role="alert">{{ error }} <button class="quiet" @click="error = ''">关闭</button></p>
    <div class="play-space" :class="{ 'dragging-card': drag }">
      <div class="map-stage" :data-drop-zone="drag && dropPrompt ? '' : undefined">
        <TableMap :game="game" :catalog="catalog" :active-id="str(active?.id)" :actions="mapActions" :pending="pending" @inspect="inspect" @choose="choose" @actions="openQuick" />
        <div v-if="drag && dropPrompt" class="drop-targets" aria-hidden="true"><div>{{ dropPrompt }}</div></div>
        <section v-if="test.id" class="skill-banner" aria-label="技能检定">
          <h2>{{ list(test.skills).map((skill) => skills[tag(skill)]).filter(Boolean).join(' / ') || '技能' }}检定</h2>
          <div class="test-values"><div><span>技能</span><strong>{{ testValue ?? '—' }}</strong></div><b>:</b><div><span>难度</span><strong>{{ testDifficulty ?? '—' }}</strong></div></div>
          <div class="skill-notes"><span v-if="odds !== null">成功率 {{ odds }}%</span><span v-else-if="margin !== null">差值 {{ margin >= 0 ? '+' : '' }}{{ margin }}</span><span v-if="revealed.length">{{ revealed.join('、') }}</span><span v-else-if="tray.some((card) => choicesFor(card).some((choice) => dropZone(choice, cardType(card)) === 'commit'))">可拖牌投入</span></div>
          <div v-if="committed.length" class="small-cards" aria-label="已投入卡牌"><button v-for="card in committed" :key="card.id" :aria-label="titleFor(card, catalog)" @click="openQuick(card, $event.currentTarget as HTMLElement)"><CardArt :card="card" :name="titleFor(card, catalog)" :type="cardType(card)" crop /></button></div>
          <button v-for="choice in skillChoices" :key="choice.index" class="primary" :disabled="pending" @click="choose(choice.index)">{{ choice.title }}</button>
        </section>
      </div>
      <aside v-if="!compactDecision" id="decision-panel" class="decision" aria-label="当前决定">
        <div class="decision-head"><h2>{{ q.heading ? translate(q.heading) : '当前决定' }}</h2><span v-if="pending" role="status" class="muted">处理中…</span></div>
        <p v-if="q.cost" class="muted">费用：{{ q.cost }}</p>
        <p v-if="num(q.q.amount) !== null" class="muted">{{ q.kind === 'ChooseUpToN' ? '最多选择' : '还需选择' }} {{ q.q.amount }} 项</p>
        <div v-if="decisionCards.length" class="small-cards" aria-label="相关卡牌">
          <TrayCard v-for="(card, index) in decisionCards" :key="`${card.id}-${index}`" class="decision-card" :card="card" :title="titleFor(card, catalog)"
            :type="cardType(card)" :actionable="choicesFor(card).length > 0" :enabled="!pending" :question="questionKey"
            @inspect="inspect(card)" @actions="openQuick(card, $event)" @drag="dragCard(card, $event)" @drop="dropCard" @cancel="cancelDrag" />
        </div>
        <button v-if="q.kind === 'Read'" class="primary wide" @click="show('read')">阅读剧情</button>
        <template v-else-if="chooseDeck">
          <p class="muted">选择这位调查员使用的牌组。</p>
          <button v-for="deck in availableDecks" :key="deck.id" :disabled="pending" @click="request(deckAnswer(deck.id, playerId))">{{ deck.name }}</button>
          <button v-for="starter in availableStarters" :key="starter.id" class="primary" :disabled="pending" @click="request({ tag: 'DeckListAnswer', deckList: starter.decklist, playerId })">使用{{ translatedCard(catalog, starter.investigatorCode)?.name || starter.investigatorName }}预置牌组</button>
          <p v-if="!availableDecks.length && !availableStarters.length" class="muted">没有可用牌组。可返回大厅导入。</p>
        </template>
        <form v-else-if="amountQuestion" class="amount-form" @submit.prevent="submitAmounts">
          <label v-for="field in amountFields" :key="str(field.choiceId)">{{ translate(str(field.label || field.title)) }}
            <input v-model.number="amounts[str(field.choiceId)]" type="number" inputmode="numeric" :min="num(field.minBound) ?? 0" :max="num(field.maxBound) ?? 0" required>
          </label>
          <div class="row"><span class="pill">合计 {{ total }}</span><button class="primary" :disabled="pending || !amountOkay">确认数量</button></div>
        </form>
        <template v-else-if="q.kind === 'ContinueCampaign'">
          <button v-if="continuation" class="primary" :disabled="pending" @click="request({ tag: 'CampaignStepAnswer', contents: continuation })">继续战役</button>
          <p v-else class="muted" role="status">尚未收到下一战役步骤，请通过牌局菜单重新同步。</p>
        </template>
        <button v-else-if="q.kind === 'PickScenarioSettings' && cardCode(str(scenario.id)) === '01104'" class="primary" :disabled="pending" @click="request({ tag: 'StandaloneSettingsAnswer', contents: [] })">以默认设置开始场景</button>
        <template v-else-if="q.kind === 'PickSupplies' && choices.length">
          <p>剩余补给点：<strong>{{ q.q.pointsRemaining }}</strong></p>
          <div v-if="supplyCounts.length" class="row" aria-label="已选补给">
            <span v-for="[name, count] in supplyCounts" :key="name" class="pill">{{ supplyName(name) }} × {{ count }}</span>
          </div>
          <div class="option-list">
            <button v-for="choice in supplyOptions" :key="choice.index" class="supply-choice" :disabled="pending || choice.kind === 'InvalidLabel' || choice.kind === 'Info'" @click="choose(choice.index)">
              {{ choice.title }}<small v-if="choice.tooltip">{{ translate(translate(choice.tooltip)) }}</small>
            </button>
          </div>
          <button class="primary" :disabled="pending" @click="choose(0)">完成补给选择</button>
        </template>
        <div v-else-if="choices.length" class="option-list">
          <div v-for="choice in choiceRows" :key="choice.index" class="choice-row">
            <TrayCard v-if="choice.card" class="decision-card" :card="choice.card" :title="titleFor(choice.card, catalog)"
              :type="cardType(choice.card)" :actionable="selectable(choice) && choicesFor(choice.card).length > 0" :enabled="!pending" :question="questionKey"
              @inspect="inspect(choice.card)" @actions="openQuick(choice.card, $event)" @drag="dragCard(choice.card, $event)" @drop="dropCard" @cancel="cancelDrag" />
            <button class="choice-button" :class="{ primary: choices.length === 1 }" :disabled="pending || choice.kind === 'InvalidLabel' || choice.kind === 'Info'" @click="choose(choice.index)">{{ choice.title }}</button>
          </div>
        </div>
        <p v-else-if="!q.kind" class="muted">{{ tag(game.gameState) === 'IsPending' ? '等待其他玩家加入。可从菜单复制牌局链接。' : '等待牌局推进或同伴行动。' }}</p>
        <div v-else class="fallback"><p>此决定暂不支持触屏操作（{{ q.kind }}）。</p><a :href="legacyUrl" target="_blank" rel="noopener">在原版网页中打开此局 ↗</a></div>
      </aside>
    </div>
    <footer class="investigator-dock">
      <section v-if="active && investigatorCard" class="investigator-hud" aria-label="调查员与装备">
        <div class="equipment-grid" aria-label="装备槽">
          <div v-for="slot in equipment" :key="slot.key" class="equipment-slot" :aria-label="slot.label">
            <GearCard v-for="card in slot.cards" :key="card.id" :card="card" :title="titleFor(card, catalog)" :type="cardType(card)" :stats="gearStats(card)" :actionable="choicesFor(card).length > 0" @open="openQuick(card, $event)" />
            <span v-if="!slot.cards.length">{{ slot.label }}</span>
          </div>
        </div>
        <div v-if="extraAssets.length || threats.length" class="extra-gear">
          <span v-if="extraAssets.length">额外支援 {{ extraAssets.length }}</span>
          <GearCard v-for="card in extraAssets" :key="card.id" :card="card" :title="titleFor(card, catalog)" :type="cardType(card)" :stats="gearStats(card)" :actionable="choicesFor(card).length > 0" @open="openQuick(card, $event)" />
          <span v-if="threats.length" class="damage">威胁 {{ threats.length }}</span>
          <GearCard v-for="card in threats" :key="card.id" :card="card" :title="titleFor(card, catalog)" :type="cardType(card)" :stats="gearStats(card)" :actionable="choicesFor(card).length > 0" @open="openQuick(card, $event)" />
        </div>
        <div class="investigator-ledger">
          <button class="portrait" @click="inspect(investigatorCard)"><CardArt :card="investigatorCard" :name="titleFor(investigatorCard, catalog)" type="investigator" crop eager /><strong>{{ titleFor(investigatorCard, catalog) }}</strong></button>
          <div class="stats" aria-label="调查员状态">
            <div class="attribute-strip"><span v-for="stat in attributes" :key="stat.label" :class="{ modified: stat.modified }">{{ stat.label }} <b>{{ stat.value ?? '—' }}</b></span></div>
            <div class="vital-strip"><span class="damage">伤 {{ activeTokens.Damage ?? 0 }}/{{ num(active.modifiedHealth) ?? active.health ?? '—' }}</span><span class="horror">惧 {{ activeTokens.Horror ?? 0 }}/{{ active.sanity ?? '—' }}</span><span>资 {{ activeTokens.Resource ?? 0 }}</span><span>线 {{ activeTokens.Clue ?? 0 }}</span></div>
            <div v-if="num(active.remainingActions) !== null" class="action-arrows" :aria-label="`剩余行动 ${active.remainingActions}`">行动 <span v-for="arrow in Math.max(3, num(active.remainingActions) ?? 0)" :key="arrow" :class="{ unused: arrow <= (num(active.remainingActions) ?? 0) }" aria-hidden="true">▶</span></div>
          </div>
        </div>
      </section>
      <section v-if="active" class="hand-hud" aria-label="手牌">
        <div class="hand-heading"><strong>手牌 <span>{{ tray.length }}</span></strong><span v-if="tray.some((card) => choicesFor(card).length)" class="gesture-hint">向上拖牌 · 长按看操作</span></div>
        <div class="tray"><div class="fan" :class="{ 'wide-hand': tray.length > 6 }">
          <TrayCard v-for="(card, index) in tray" :key="card.id" :style="fanPose(index, tray.length)" :card="card" :title="titleFor(card, catalog)"
            :type="cardType(card)" :cost="translatedCard(catalog, card.code)?.cost" :actionable="choicesFor(card).length > 0"
            :enabled="!pending" :question="questionKey" @inspect="inspect(card)" @actions="openQuick(card, $event)"
            @drag="dragCard(card, $event)" @drop="dropCard" @cancel="cancelDrag" />
          <p v-if="!tray.length" class="muted">暂无手牌</p>
        </div></div>
      </section>
      <section class="action-corner" aria-label="牌堆与回合操作">
        <div class="piles">
          <button v-if="active" :class="{ actionable: drawChoice }" :disabled="pending || !drawChoice" :aria-label="drawChoice ? '抽一张牌' : '牌库'" @click="drawChoice && choose(drawChoice.index)">牌库 <b>{{ num(active.deckSize) ?? list(active.deck).length }}</b></button>
          <button v-if="active" @click="show('discard')">弃牌 <b>{{ discard.length }}</b></button>
          <button v-if="scenario.id" :class="{ actionable: encounterChoice }" :disabled="pending || !encounterChoice" :aria-label="encounterChoice ? '抽遭遇牌' : '遭遇牌堆'" @click="encounterChoice && choose(encounterChoice.index)">遭遇 <b>{{ num(game.encounterDeckSize) ?? list(scenario.encounterDeck).length }}</b></button>
          <button v-if="scenario.id" @click="show('victory')">胜利 <b>{{ victory.length }}</b></button>
        </div>
        <div class="corner-secondary">
          <button v-if="resourceChoice" :disabled="pending" @click="choose(resourceChoice.index)">＋ 资源</button>
          <button v-if="ordinaryWindow || inlineSkill || mulliganDone || encounterChoice || showDecisions" :aria-expanded="!compactDecision" aria-controls="decision-panel" @click="showDecisions = !showDecisions">{{ compactDecision ? '全部选项' : '收起选项' }}</button>
        </div>
        <button v-if="quickChoice || mulliganDone" class="primary end-turn" :disabled="pending" @click="choose((quickChoice ?? mulliganDone)!.index)">{{ quickChoice?.kind === 'SkipTriggersButton' ? '跳过窗口' : quickChoice?.title ?? '完成换牌' }} <span aria-hidden="true">›</span></button>
        <p v-else class="corner-status" role="status">{{ pending ? '处理中…' : q.kind ? '当前决定' : '等待牌局推进' }}</p>
      </section>
    </footer>
    <Teleport to="body">
      <div v-if="drag" class="drag-card" :style="{ left: `${drag.x}px`, top: `${drag.y}px` }" aria-hidden="true"><CardArt :card="drag.card" :name="titleFor(drag.card, catalog)" :type="cardType(drag.card)" crop eager /></div>
      <div v-if="quick" class="quick-overlay" @click.self="closeQuick">
        <section ref="actionPopover" class="action-popover" role="dialog" :aria-label="titleFor(quick.card, catalog)" @keydown.esc.stop="closeQuick">
          <div class="decision-head"><h3>{{ titleFor(quick.card, catalog) }}</h3><button class="quiet" aria-label="关闭卡牌操作" @click="closeQuick">×</button></div>
          <button v-for="choice in quickChoices" :key="choice.index" class="primary" :disabled="pending" @click="choose(choice.index)">{{ choice.title }}</button>
          <button @click="inspect(quick.card)">查看大图</button>
        </section>
      </div>
    </Teleport>
    <dialog ref="dialog" class="sheet" :class="`sheet-${panel}`" :aria-label="panel === 'card' ? inspectorTitle : panel === 'read' ? storyTitle : '调查桌工具'"
      @pointerdown="backdropPressed = $event.target === dialog" @click.self="backdropPressed && dialog?.close()">
      <div class="sheet-inner">
        <header class="sheet-head"><h2>{{ panel === 'card' ? inspectorTitle : panel === 'read' ? storyTitle : panel === 'chaos' ? '混乱袋' : panel === 'log' ? '游戏日志' : panel === 'ai' ? 'AI 队友' : panel === 'discard' ? '弃牌堆' : panel === 'victory' ? '胜利牌' : '牌局菜单' }}</h2><button aria-label="关闭面板" @click="dialog?.close()">关闭</button></header>
        <div v-if="panel === 'card' && inspectorCard" class="inspector">
          <div class="inspect-art"><CardArt :card="inspectorCard" :name="inspectorTitle" eager /><button v-if="!inspectorCard.facedown && (definition?.double_sided || inspectorCard.flippable)" @click="flipped = !flipped">{{ flipped ? '查看正面' : '查看背面' }}</button></div>
          <div class="inspect-copy">
            <p v-if="definition?.subname || definition?.type_name" class="muted">{{ [definition?.subname, definition?.type_name].filter(Boolean).join(' · ') }}</p>
            <p v-if="!flipped && definition?.traits" class="traits">{{ definition.traits }}</p>
            <div v-if="!inspectorCard.facedown" class="inspect-stats"><span v-for="stat in statLine(inspectorCard)" :key="stat" class="pill">{{ stat }}</span></div>
            <section v-if="keywords.length" class="keyword-list" aria-label="关键词解释">
              <div class="row"><button v-for="term in keywords" :key="term.name" :aria-pressed="keyword === term.name" @click="keyword = keyword === term.name ? '' : term.name">{{ term.name }}</button></div>
              <p v-if="keywordDescription" role="status"><strong>{{ keyword }}：</strong>{{ keywordDescription }}</p>
            </section>
            <p v-if="!inspectorCard.facedown && (flipped ? definition?.back_text : definition?.text)" class="rules"><template v-for="(part, index) in cardText(flipped ? definition?.back_text : definition?.text)" :key="index"><span v-if="part.label" class="rule-icon" :aria-label="part.label" :title="part.label">{{ part.text }}<small>{{ part.label }}</small></span><template v-else>{{ part.text }}</template></template></p>
            <p v-else class="muted">{{ inspectorCard.facedown ? '此卡尚未公开。' : '这一面没有可用的中文规则文本，请查看卡图。' }}</p>
            <p v-if="!inspectorCard.facedown && (flipped ? definition?.back_flavor : definition?.flavor)" class="flavor">{{ flipped ? definition?.back_flavor : definition?.flavor }}</p>
            <div v-if="inspectorChoices.length" class="inspector-actions"><h3>可执行操作</h3><button v-for="choice in inspectorChoices" :key="choice.index" class="primary" :disabled="pending || choice.kind === 'InvalidLabel' || choice.kind === 'Info'" @click="choose(choice.index)">{{ choice.title }}</button></div>
          </div>
        </div>
        <div v-else-if="panel === 'read'" class="reader">
          <p v-if="localeError" class="error" role="alert">{{ localeError }}</p>
          <p v-for="(paragraph, index) in story" :key="index">{{ paragraph }}</p>
          <div v-if="q.cards.length" class="small-cards"><button v-for="(code, index) in q.cards" :key="`${code}-${index}`" @click="inspect({ id: code, code })"><CardArt :card="{ id: code, code }" :name="titleFor({ id: code, code }, catalog)" eager /></button></div>
          <button v-for="choice in choices" :key="choice.index" class="primary" :disabled="pending || choice.kind === 'Info' || choice.kind === 'InvalidLabel'" @click="choose(choice.index)">{{ choice.title }}</button>
        </div>
        <div v-else-if="panel === 'chaos'" class="panel-content">
          <p v-if="!chaosCounts.length" class="muted">当前场景尚未设置混乱袋。</p>
          <div class="chaos-grid"><span v-for="[face, count] in chaosCounts" :key="face" class="pill">{{ face }} × {{ count }}</span></div>
          <p v-if="odds !== null">当前检定预计成功率：{{ odds }}%</p>
          <button v-if="reference" @click="inspect(reference)">查看场景混乱标记参考卡</button>
        </div>
        <div v-else-if="panel === 'log'" class="panel-content"><p v-if="!log.length" class="muted">当前没有日志。</p><ol class="log-list"><li v-for="(line, index) in log" :key="index">{{ line }}</li></ol></div>
        <div v-else-if="panel === 'discard' || panel === 'victory'" class="panel-content">
          <div class="small-cards"><button v-for="card in panel === 'discard' ? discard : victory" :key="card.id" @click="inspect(card)"><CardArt :card="card" :name="titleFor(card, catalog)" /></button></div>
          <p v-if="!(panel === 'discard' ? discard : victory).length" class="muted">这里还没有卡牌。</p>
        </div>
        <div v-else-if="panel === 'menu'" class="panel-content menu">
          <a :href="legacyUrl">切换到桌面版</a>
          <button :disabled="pending" @click="resync">重新同步牌局</button>
          <button v-if="redo" :disabled="pending" @click="request(undefined, '/redo')">重做一步</button>
          <label>邀请链接<input :value="inviteUrl" readonly @focus="($event.target as HTMLInputElement).select()"></label><button @click="copyInvite">复制邀请链接</button>
        </div>
        <div v-show="panel === 'ai'"><AiDrawer :game-id="gameId" :turns="transcript.sections" @status="aiStatus = $event" /></div>
      </div>
    </dialog>
  </main>
</template>
