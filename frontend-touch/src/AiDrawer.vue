<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import {
  checkAiHealth, confirmAiSuggestion, fetchAiPresets, fetchAiStatus, joinAiTeammate, leaveAiTeammate,
  resyncAiTeammate, sendAiChat, setAiMode, subscribeAiEvents, type AiPlayMode, type AiPresetDeck,
  type AiSessionActivity, type AiSessionStatus,
} from '../../frontend/src/arkham/aiTeammateApi'
import { messageFor } from './api'
import type { TurnLog } from './turnLog'

const props = defineProps<{ gameId: string; turns: TurnLog[] }>()
const emit = defineEmits<{ status: [value: AiSessionStatus | null] }>()
const status = ref<AiSessionStatus | null>(null)
watch(status, (value) => emit('status', value))
const presets = ref<AiPresetDeck[]>([])
const preset = ref('auto')
const service = ref<'checking' | 'offline' | 'ready'>('checking')
const streamLost = ref(false)
const error = ref('')
const busy = ref(false)
const message = ref('')
const mirror = ref(true)
const modes: { id: AiPlayMode; label: string }[] = [
  { id: 'auto', label: '自动' }, { id: 'suggest', label: '仅建议' }, { id: 'paused', label: '暂停' },
]
const activity: Record<AiSessionActivity, string> = {
  idle: '等待牌局', connecting: '正在连接', thinking_l1: '正在判断行动', planning_l2: '正在规划战术',
  awaiting_confirm: '等待你确认', awaiting_human: '等你操作剧情/推进', paused_unsupported: '需要手动处理', error: '操作遇到问题',
}
const prompts = ['这回合优先做什么？', '现在最大的风险是什么？', '请优先和我一起收集线索。']
let alive = true
let unsubscribe: (() => void) | undefined
let update = 0

async function connect() {
  unsubscribe?.()
  service.value = 'checking'
  error.value = ''
  streamLost.value = false
  const health = await checkAiHealth()
  if (!alive) return
  service.value = health ? 'ready' : 'offline'
  if (!health) return
  const initial = update
  unsubscribe = subscribeAiEvents(props.gameId, (next) => {
    update++
    status.value = next
    streamLost.value = false
  }, () => { streamLost.value = true })
  const [snapshot, options] = await Promise.allSettled([fetchAiStatus(props.gameId), fetchAiPresets()])
  if (!alive) return
  if (snapshot.status === 'fulfilled' && snapshot.value && update === initial) status.value = snapshot.value
  if (options.status === 'fulfilled') presets.value = options.value
  else error.value = `无法读取预设牌组：${messageFor(options.reason)}`
}

async function run(action: () => Promise<AiSessionStatus | null>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const initial = update
  try {
    const next = await action()
    if (alive && (next === null || update === initial)) status.value = next
  } catch (issue) { if (alive) error.value = messageFor(issue) }
  finally { if (alive) busy.value = false }
}

function send() {
  const text = message.value.trim()
  if (!text) return
  return run(async () => {
    const response = await sendAiChat(props.gameId, text, mirror.value)
    if (message.value.trim() === text) message.value = ''
    return response.status
  })
}

onMounted(connect)
onUnmounted(() => { alive = false; unsubscribe?.() })
</script>

<template>
  <div class="panel-content ai-panel">
    <p v-if="service === 'checking'" role="status">正在连接队友服务…</p>
    <template v-else-if="service === 'offline'">
      <p role="status">队友服务未连接。你仍然可以继续当前牌局。</p>
      <button @click="connect">重新连接</button>
    </template>
    <template v-else-if="!status?.joined">
      <p class="muted">为双人联机牌局补上一个空席位。智能配对会优先补足你当前调查员的弱项。</p>
      <label>队友牌组
        <select v-model="preset" :disabled="busy">
          <option value="auto">智能配对</option>
          <option v-for="deck in presets" :key="deck.id" :value="deck.id">{{ deck.investigatorNameZh }} · {{ deck.roleLabelZh }}</option>
        </select>
      </label>
      <button class="primary" :disabled="busy" @click="run(() => joinAiTeammate(gameId, preset))">{{ busy ? '正在加入…' : '让 AI 队友加入本局' }}</button>
    </template>
    <template v-else>
      <div class="ai-status" role="status">
        <strong>{{ status.investigatorName || 'AI 队友' }}</strong>
        <span v-if="status.activity === 'thinking_l1' || status.activity === 'planning_l2' || status.lastTier" class="pill">{{ status.activity === 'thinking_l1' ? 'L1' : status.activity === 'planning_l2' ? 'L2' : status.lastTier }}</span>
        <span>{{ activity[status.activity] }}</span>
      </div>
      <p v-if="status.lastActionLabel" class="muted">上一步：{{ status.lastActionLabel }}</p>
      <p v-if="status.unsupportedNotice || status.lastError" class="error" role="alert">{{ status.unsupportedNotice || status.lastError }}</p>
      <div class="row" role="group" aria-label="队友操作模式">
        <button v-for="mode in modes" :key="mode.id" :class="{ primary: status.mode === mode.id }" :aria-pressed="status.mode === mode.id" :disabled="busy || status.mode === mode.id" @click="run(() => setAiMode(gameId, mode.id))">{{ mode.label }}</button>
      </div>
      <section v-if="status.pendingSuggestion" class="ai-pane">
        <h3>待确认建议</h3>
        <p>{{ status.pendingSuggestion.recommendedLabel }} · {{ status.pendingSuggestion.tier }}</p>
        <p class="muted">{{ status.pendingSuggestion.reasoning }}</p>
        <button class="primary" :disabled="busy" @click="run(() => confirmAiSuggestion(gameId))">确认建议</button>
        <details v-if="status.pendingSuggestion.options.length > 1">
          <summary>选择其他行动</summary>
          <div class="row">
            <button v-for="option in status.pendingSuggestion.options" :key="option.index" :disabled="busy" @click="run(() => confirmAiSuggestion(gameId, option.index))">{{ option.label }}</button>
          </div>
        </details>
      </section>
    </template>
    <p v-if="streamLost" class="muted" role="status">实时状态中断，正在重连…</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <details class="ai-pane">
      <summary>队友行动摘要</summary>
      <p v-if="!status?.turnSummaries?.length && !status?.recentActions?.length" class="muted">AI 尚未执行行动。</p>
      <ol v-if="status?.turnSummaries?.length" class="log-list">
        <li v-for="turn in [...status.turnSummaries].reverse().slice(0, 8)" :key="turn.id">
          <strong>{{ turn.phaseZh }} · 第 {{ turn.round }} 轮</strong><p>{{ turn.summaryZh }}</p>
        </li>
      </ol>
      <ul v-if="status?.recentActions?.length" class="log-list">
        <li v-for="action in [...status.recentActions].reverse().slice(0, 6)" :key="action.id">{{ action.compactZh || action.labelZh }} · {{ action.tier }}</li>
      </ul>
      <h3>全队行动</h3>
      <p v-if="!turns.length" class="muted">牌局暂无行动记录。</p>
      <details v-for="turn in turns" :key="turn.id"><summary>{{ turn.title }}</summary>
        <ul class="log-list"><li v-for="(line, index) in turn.lines" :key="index">{{ line }}</li></ul>
      </details>
    </details>
    <template v-if="status?.joined">
      <section class="ai-pane">
        <h3>战术对话</h3>
        <ol v-if="status.chatHistory.length" class="log-list" aria-live="polite">
          <li v-for="entry in status.chatHistory.slice(-12)" :key="entry.id">
            <strong>{{ entry.role === 'user' ? '你' : entry.role === 'assistant' ? '队友' : '系统' }}</strong> · {{ entry.content }}
          </li>
        </ol>
        <div class="row">
          <button v-for="prompt in prompts" :key="prompt" type="button" :disabled="busy" @click="message = prompt">{{ prompt }}</button>
        </div>
        <form @submit.prevent="send">
          <label>给队友留言<textarea v-model="message" rows="2" maxlength="1000" :disabled="busy" /></label>
          <label class="ai-mirror"><input v-model="mirror" type="checkbox">同步到牌局日志</label>
          <button class="primary" :disabled="busy || !message.trim()">{{ busy ? '正在处理…' : '发送' }}</button>
        </form>
      </section>
      <div class="row">
        <button :disabled="busy" @click="run(() => resyncAiTeammate(gameId))">重新同步队友</button>
        <button :disabled="busy" @click="run(async () => { await leaveAiTeammate(gameId); return null })">断开 AI 队友</button>
      </div>
    </template>
  </div>
</template>
