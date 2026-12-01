<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import campaigns from '../../frontend/src/arkham/data/campaigns.json'
import campaignNames from '../../frontend/src/locales/zh-cn/campaignNames.json'
import scenarioNames from '../../frontend/src/locales/zh-cn/scenarioNames.json'
import { STARTER_DECKS, type StarterDeck } from '../../frontend/src/arkham/data/starterDecks'
import { api, ApiError, loadToken, messageFor, saveToken } from './api'
import { cardCode, translatedCard, type CardDefinition } from './cards'
import { deckUrl, obj, str, tag, type Deck, type Wire } from './wire'
import GameTable from './GameTable.vue'

const token = ref('')
const username = ref('')
const ready = ref(false)
const busy = ref(false)
const error = ref('')
const catalogError = ref('')
const catalog = shallowRef(new Map<string, CardDefinition>())
const games = shallowRef<Wire[]>([])
const decks = shallowRef<Deck[]>([])
const gameId = ref('')
const section = ref<'games' | 'create' | 'decks' | 'join'>('games')
const register = ref(false)
const login = ref({ email: '', password: '', username: '' })
const joinInput = ref('')
const deckInput = ref('')
const desktopUrl = import.meta.env.VITE_LEGACY_URL || (import.meta.env.BASE_URL === '/' ? `${location.protocol}//${location.hostname}:3030` : '/')
const settings = ref({ campaign: '01', scenario: '01104', useCampaign: true, mode: 'single', difficulty: 'Standard', name: '', deckIds: ['', ''] })
const scenarioFiles = import.meta.glob<unknown>(['../../frontend/src/arkham/data/*.json', '!../../frontend/src/arkham/data/{campaigns,cycles,narratives,sets}.json'], { eager: true, import: 'default' })
const scenarios = computed(() => Object.values(scenarioFiles).flatMap((file) => Array.isArray(file)
  ? file.map(obj).filter((entry) => entry.campaign === settings.value.campaign).map((entry) => str(entry.id)).filter(Boolean)
  : []))
const chinese = (source: Record<string, string>, code: string, fallback = code) => source[code] ?? fallback
const campaignName = (code: string, fallback?: string) => chinese(campaignNames, code, fallback)
const scenarioName = (code: string) => chinese(scenarioNames, cardCode(code))
const gameTitle = (entry: Wire) => {
  const scenario = obj(entry.scenario)
  const campaign = obj(entry.campaign)
  return str(scenario.id) ? scenarioName(str(scenario.id)) : str(campaign.id) ? campaignName(str(campaign.id)) : '调查记录'
}

function readRoute() {
  const match = /^#\/games\/([0-9a-f-]+)$/i.exec(location.hash)
  gameId.value = match?.[1] ?? ''
  const invite = /^#\/join\/([0-9a-f-]+)$/i.exec(location.hash)
  if (invite) { joinInput.value = invite[1]; section.value = 'join' }
}
function open(id: string) { location.hash = `/games/${id}`; readRoute() }
async function home() {
  location.hash = ''; readRoute()
  await run(refresh)
}
async function refresh() {
  const [gameList, deckList] = await Promise.all([api<Wire[]>('arkham/games', token.value), api<Deck[]>('arkham/decks', token.value)])
  games.value = gameList
  decks.value = deckList
}
function logout() {
  try { saveToken('') } catch (issue) { console.error('Could not clear local token', issue) }
  token.value = ''; username.value = ''; games.value = []; decks.value = []; gameId.value = ''; location.hash = ''
}
async function run(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await work() }
  catch (issue) { error.value = messageFor(issue) }
  finally { busy.value = false }
}
async function signIn() {
  await run(async () => {
    const data = await api<{ token: string }>(register.value ? 'register' : 'authenticate', '', 'POST',
      register.value ? login.value : { email: login.value.email, password: login.value.password })
    if (!data.token) throw new Error('服务器没有返回登录凭证。')
    await authorize(data.token)
    login.value.password = ''
    register.value = false
  })
}
async function authorize(nextToken: string) {
  const user = await api<{ username: string }>('whoami', nextToken)
  saveToken(nextToken)
  username.value = user.username
  token.value = nextToken
  await refresh()
}
async function loadCards() {
  try {
    const response = await fetch('/touch-cards.json')
    if (!response.ok) throw new Error(`中文卡牌资料未加载 (${response.status})`)
    const records = (await response.json()) as CardDefinition[]
    catalog.value = new Map(records.map((record) => [record.code, record]))
  } catch (issue) { catalogError.value = messageFor(issue) }
}
async function addDeck(starter?: StarterDeck) {
  const url = starter ? null : deckUrl(deckInput.value)
  const list = starter?.decklist ?? await api<Deck['list'] & { id: string | number }>('arkham/decks/fetch', token.value, 'POST', { url })
  const id = String(list.id)
  const deck = await api<Deck>('arkham/decks', token.value, 'POST', { deckId: id, deckName: list.name, deckUrl: url, deckList: list, deckOverlay: null })
  decks.value = [...decks.value.filter((existing) => existing.id !== deck.id), deck]
  deckInput.value = ''
}
async function create() {
  const s = settings.value
  const playerCount = s.mode === 'single' ? 1 : 2
  const game = await api<Wire>('arkham/games', token.value, 'POST', {
    deckIds: s.deckIds.slice(0, s.mode === 'solo' ? 2 : 1).map((id) => id || null),
    playerCount, campaignId: s.useCampaign ? s.campaign : null, scenarioId: s.useCampaign ? null : s.scenario,
    difficulty: s.difficulty, campaignName: s.name.trim() || (s.useCampaign ? campaignName(s.campaign) : scenarioName(s.scenario)),
    multiplayerVariant: s.mode === 'solo' ? 'Solo' : 'WithFriends', includeTarotReadings: false, options: [],
    achievementsEnabled: true, allowSpectators: false,
  })
  open(str(game.id))
}
async function join() {
  const id = joinInput.value.trim().match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i)?.[0]
  if (!id) throw new Error('请输入牌局链接或完整编号。')
  await api(`arkham/games/${id}/join`, token.value, 'PUT')
  open(id)
}

onMounted(async () => {
  window.addEventListener('hashchange', readRoute)
  readRoute()
  void loadCards()
  try {
    const saved = loadToken()
    if (saved) await authorize(saved)
  } catch (issue) {
    if (issue instanceof ApiError && [401, 403].includes(issue.status)) {
      try { saveToken('') } catch (storageIssue) { console.error('Could not clear local token', storageIssue) }
    }
    error.value = messageFor(issue)
  } finally { ready.value = true }
})
onUnmounted(() => window.removeEventListener('hashchange', readRoute))
</script>

<template>
  <div class="app">
    <p v-if="catalogError" class="catalog-error" role="status">{{ catalogError }}</p>
    <div v-if="!ready" class="center-state" role="status">正在打开调查桌…</div>
    <GameTable v-else-if="token && gameId" :key="gameId" :game-id="gameId" :token="token" :catalog="catalog" :decks="decks" @home="home" />
    <main v-else-if="!token" class="auth">
      <div class="auth-seal" aria-hidden="true"></div>
      <section class="auth-content">
        <h1>诡镇奇谈<span>调查桌</span></h1>
        <p>登录后继续调查，或召集同伴开始新牌局。</p>
        <form @submit.prevent="signIn">
          <label v-if="register">昵称<input v-model.trim="login.username" autocomplete="nickname" required></label>
          <label>邮箱<input v-model.trim="login.email" type="email" autocomplete="email" required></label>
          <label>密码<input v-model="login.password" type="password" :autocomplete="register ? 'new-password' : 'current-password'" required></label>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <button class="primary" :disabled="busy">{{ busy ? '请稍候…' : register ? '注册并进入' : '登录' }}</button>
        </form>
        <button class="quiet" type="button" @click="register = !register; error = ''">{{ register ? '已有账号，返回登录' : '没有账号？注册' }}</button>
        <a :href="desktopUrl">切换到桌面版</a>
      </section>
    </main>
    <main v-else class="lobby">
      <header class="lobby-header">
        <button class="wordmark quiet" @click="section = 'games'"><img src="/seal.svg" alt="">诡镇奇谈 <span>调查桌</span></button>
        <div class="row"><a :href="desktopUrl">桌面版</a><span class="muted">{{ username }}</span><button class="quiet" @click="logout">退出登录</button></div>
      </header>
      <div class="lobby-inner">
        <nav class="tabs" aria-label="大厅" >
          <button :aria-current="section === 'games' ? 'page' : undefined" @click="section = 'games'">我的牌局</button>
          <button :aria-current="section === 'decks' ? 'page' : undefined" @click="section = 'decks'">牌组</button>
          <button :aria-current="section === 'join' ? 'page' : undefined" @click="section = 'join'">加入牌局</button>
        </nav>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <section v-if="section === 'games'">
          <div class="section-head"><h1>我的牌局</h1><button class="primary" @click="section = 'create'">＋ 新建牌局</button></div>
          <div class="game-grid">
            <button v-for="entry in games" :key="str(entry.id)" class="game-entry" :disabled="entry.tag === 'error'" @click="open(str(entry.id))">
              <span class="entry-seal" aria-hidden="true">◇</span><span class="muted">{{ gameTitle(entry) }}</span>
              <strong>{{ entry.name }}</strong><span>{{ entry.tag === 'error' ? '此牌局无法读取' : tag(entry.gameState) === 'IsPending' ? '等待开始' : '打开调查桌 →' }}</span>
            </button>
            <p v-if="!games.length" class="empty-note">还没有牌局。第一次调查可以从「狂热之夜」开始。</p>
          </div>
        </section>
        <section v-else-if="section === 'create'" class="form-panel">
          <h1>新建牌局</h1>
          <form @submit.prevent="run(create)">
            <div class="form-grid">
              <label>模式<select v-model="settings.useCampaign"><option :value="true">完整战役</option><option :value="false">独立场景</option></select></label>
              <label>战役<select v-model="settings.campaign" @change="settings.scenario = scenarios[0] || ''"><option v-for="campaign in campaigns" :key="campaign.id" :value="campaign.id">{{ campaignName(campaign.id, campaign.name) }}</option></select></label>
              <label v-if="!settings.useCampaign">场景<select v-model="settings.scenario" required><option v-for="scenario in scenarios" :key="scenario" :value="scenario">{{ scenarioName(scenario) }}</option></select></label>
              <label>席位<select v-model="settings.mode"><option value="single">单人 · 1 位调查员</option><option value="solo">单人多开 · 2 位调查员</option><option value="friends">好友联机 · 2 位玩家</option></select></label>
              <label>难度<select v-model="settings.difficulty"><option value="Easy">简单</option><option value="Standard">标准</option><option value="Hard">困难</option><option value="Expert">专家</option></select></label>
              <label>牌局名称<input v-model="settings.name" :placeholder="settings.useCampaign ? campaignName(settings.campaign) : scenarioName(settings.scenario)" maxlength="100"></label>
              <label v-for="(_, index) in settings.deckIds.slice(0, settings.mode === 'solo' ? 2 : 1)" :key="index">调查员 {{ index + 1 }} 的牌组
                <select v-model="settings.deckIds[index]"><option value="">进入牌局后选牌组</option><option v-for="deck in decks" :key="deck.id" :value="deck.id">{{ deck.name }}</option></select>
              </label>
            </div>
            <div class="row"><button class="primary" :disabled="busy">创建牌局</button><button type="button" @click="section = 'games'">取消</button></div>
          </form>
        </section>
        <section v-else-if="section === 'decks'" class="form-panel">
          <div class="section-head"><h1>牌组</h1></div>
          <fieldset>
            <legend>一键导入预置牌组</legend>
            <div class="row"><button v-for="starter in STARTER_DECKS" :key="starter.id" :disabled="busy || decks.some((deck) => deck.name === starter.decklist.name)" @click="run(() => addDeck(starter))">{{ translatedCard(catalog, starter.investigatorCode)?.name || starter.investigatorName }}</button></div>
          </fieldset>
          <form @submit.prevent="run(() => addDeck())">
            <label>ArkhamDB 公开链接或牌组编号<input v-model.trim="deckInput" placeholder="https://arkhamdb.com/decklist/view/…" required></label>
            <button class="primary" :disabled="busy">导入牌组</button>
          </form>
          <ul class="deck-list"><li v-for="deck in decks" :key="deck.id"><strong>{{ deck.name }}</strong><span class="muted">{{ translatedCard(catalog, deck.list.investigator_code)?.name || deck.list.investigator_code }}</span></li></ul>
        </section>
        <section v-else class="form-panel">
          <h1>加入牌局</h1>
          <form @submit.prevent="run(join)">
            <label>好友分享的牌局链接或编号<input v-model="joinInput" required></label>
            <button class="primary" :disabled="busy">加入牌局</button>
          </form>
        </section>
      </div>
    </main>
  </div>
</template>
