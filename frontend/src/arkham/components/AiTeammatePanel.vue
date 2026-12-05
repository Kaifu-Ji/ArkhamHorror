<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  checkAiHealth,
  confirmAiSuggestion,
  fetchAiPresets,
  fetchAiStatus,
  joinAiTeammate,
  leaveAiTeammate,
  resyncAiTeammate,
  sendAiChat,
  setAiMode,
  subscribeAiEvents,
  type AiHealthInfo,
  type AiPlayMode,
  type AiPresetDeck,
  type AiSessionStatus,
} from '@/arkham/aiTeammateApi'

const props = defineProps<{
  gameId: string
  gameState: string
  open: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'status-change', value: { available: boolean; joined: boolean; activity: string; pending: boolean }): void
}>()

const serviceAvailable = ref(false)
const checkingHealth = ref(true)
const health = ref<AiHealthInfo | null>(null)
const presets = ref<AiPresetDeck[]>([])
const selectedPreset = ref<string>('auto')
const status = ref<AiSessionStatus | null>(null)

const joining = ref(false)
const sendingChat = ref(false)
const confirming = ref(false)
const actionError = ref<string | null>(null)
const chatInput = ref('')
const mirrorToLog = ref(true)
const showActionSummary = ref(true)
const showMemoryDetails = ref(false)
const chatListRef = ref<HTMLElement | null>(null)

const reversedTurnSummaries = computed(() =>
  [...(status.value?.turnSummaries ?? [])].reverse(),
)
const reversedRecentActions = computed(() =>
  [...(status.value?.recentActions ?? [])].reverse().slice(0, 12),
)

let unsubscribeSse: (() => void) | null = null

const quickPrompts = [
  '先帮我清掉同地点的怪',
  '你专心拿线索，我来抗怪',
  '别管这只怪，帮我闪避',
  '下回合我们怎么配合推进？',
]

const activityBadge = computed(() => {
  if (!serviceAvailable.value) return { text: '服务未连接', cls: 'badge--offline' }
  if (!status.value?.joined) return { text: '未加入本局', cls: 'badge--idle' }
  switch (status.value.activity) {
    case 'connecting':
      return { text: '连接对局中…', cls: 'badge--thinking' }
    case 'thinking_l1':
      return { text: 'L1 快速决策中…', cls: 'badge--l1' }
    case 'planning_l2':
      return { text: 'L2 深度规划中…', cls: 'badge--l2' }
    case 'awaiting_confirm':
      return { text: '等待你确认建议', cls: 'badge--suggest' }
    case 'awaiting_human':
      return { text: '等待你操作剧情/推进/先手', cls: 'badge--suggest' }
    case 'paused_unsupported':
      return { text: '已暂停（需手动处理）', cls: 'badge--warn' }
    case 'error':
      return { text: '连接/决策异常', cls: 'badge--error' }
    default:
      if (status.value.mode === 'paused') return { text: '已暂停', cls: 'badge--idle' }
      if (status.value.mode === 'suggest') return { text: '仅提建议模式', cls: 'badge--suggest' }
      return { text: '自动协战中', cls: 'badge--ready' }
  }
})

const canJoinNow = computed(() => !status.value?.joined)

function emitHeaderStatus() {
  emit('status-change', {
    available: serviceAvailable.value,
    joined: Boolean(status.value?.joined),
    activity: status.value?.activity ?? 'idle',
    pending: Boolean(status.value?.pendingSuggestion),
  })
}

async function scrollChatToBottom() {
  await nextTick()
  if (chatListRef.value) {
    chatListRef.value.scrollTop = chatListRef.value.scrollHeight
  }
}

function connectEvents() {
  if (unsubscribeSse) {
    unsubscribeSse()
    unsubscribeSse = null
  }
  if (!serviceAvailable.value) return
  unsubscribeSse = subscribeAiEvents(props.gameId, (nextStatus) => {
    status.value = nextStatus
    emitHeaderStatus()
    void scrollChatToBottom()
  })
}

async function initService() {
  checkingHealth.value = true
  actionError.value = null
  const h = await checkAiHealth()
  health.value = h
  serviceAvailable.value = Boolean(h)
  checkingHealth.value = false

  if (!h) {
    emitHeaderStatus()
    return
  }

  try {
    const [presetList, currentStatus] = await Promise.all([
      fetchAiPresets(),
      fetchAiStatus(props.gameId),
    ])
    presets.value = presetList
    if (currentStatus) {
      status.value = currentStatus
      if (currentStatus.presetDeckId) selectedPreset.value = currentStatus.presetDeckId
    }
    connectEvents()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '加载 AI 状态失败'
  } finally {
    emitHeaderStatus()
  }
}

async function handleJoin() {
  if (joining.value) return
  joining.value = true
  actionError.value = null
  try {
    const next = await joinAiTeammate(props.gameId, selectedPreset.value, 'auto')
    status.value = next
    emitHeaderStatus()
    void scrollChatToBottom()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : 'AI 加入失败'
  } finally {
    joining.value = false
  }
}

async function handleModeChange(mode: AiPlayMode) {
  if (!status.value?.joined) return
  actionError.value = null
  try {
    status.value = await setAiMode(props.gameId, mode)
    emitHeaderStatus()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '切换模式失败'
  }
}

async function handleConfirm(choiceIndex?: number) {
  if (confirming.value) return
  confirming.value = true
  actionError.value = null
  try {
    status.value = await confirmAiSuggestion(props.gameId, choiceIndex)
    emitHeaderStatus()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '执行建议失败'
  } finally {
    confirming.value = false
  }
}

async function handleResync() {
  actionError.value = null
  try {
    status.value = await resyncAiTeammate(props.gameId)
    emitHeaderStatus()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '同步失败'
  }
}

async function handleLeave() {
  actionError.value = null
  try {
    await leaveAiTeammate(props.gameId)
    status.value = await fetchAiStatus(props.gameId)
    emitHeaderStatus()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '断开失败'
  }
}

async function handleSendChat(presetText?: string) {
  const text = (presetText ?? chatInput.value).trim()
  if (!text || sendingChat.value) return
  sendingChat.value = true
  actionError.value = null
  if (!presetText) chatInput.value = ''
  try {
    const res = await sendAiChat(props.gameId, text, mirrorToLog.value)
    status.value = res.status
    emitHeaderStatus()
    void scrollChatToBottom()
  } catch (e) {
    actionError.value = e instanceof Error ? e.message : '发送消息失败'
  } finally {
    sendingChat.value = false
  }
}

watch(
  () => props.gameId,
  () => {
    void initService()
  },
)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      if (!serviceAvailable.value && !checkingHealth.value) {
        void initService()
      }
      void scrollChatToBottom()
    }
  },
)

onMounted(() => {
  void initService()
})

onUnmounted(() => {
  if (unsubscribeSse) unsubscribeSse()
})
</script>

<template>
  <aside
    v-if="open"
    class="ai-drawer"
    role="complementary"
    aria-label="AI 队友面板"
    @keydown.stop
  >
    <header class="ai-drawer__header">
      <div class="ai-drawer__title-group">
        <span class="ai-drawer__title">AI 队友</span>
        <span class="ai-badge" :class="activityBadge.cls">{{ activityBadge.text }}</span>
      </div>
      <div class="ai-drawer__header-actions">
        <button
          v-if="status?.joined"
          type="button"
          class="ai-icon-btn"
          title="重新同步盘面"
          @click="handleResync"
        >
          ↻
        </button>
        <button
          type="button"
          class="ai-icon-btn"
          aria-label="收起 AI 面板"
          @click="emit('update:open', false)"
        >
          ✕
        </button>
      </div>
    </header>

    <div v-if="checkingHealth" class="ai-drawer__empty">
      正在检测本地 AI 队友服务…
    </div>

    <div v-else-if="!serviceAvailable" class="ai-drawer__empty">
      <p>未检测到本地 AI 队友服务（<code>/ai-api</code>）。</p>
      <p class="ai-muted">游戏可照常进行；如需启用 AI 协战，请使用 <code>docker compose -f docker-compose.local-ai.yml up -d</code> 启动服务。</p>
      <button type="button" class="ai-btn ai-btn--primary" @click="initService">重新检测</button>
    </div>

    <div v-else class="ai-drawer__body">
      <div v-if="actionError || status?.lastError" class="ai-alert ai-alert--error">
        {{ actionError || status?.lastError }}
      </div>

      <div v-if="status?.unsupportedNotice" class="ai-alert ai-alert--warn">
        <div>{{ status.unsupportedNotice }}</div>
        <div class="ai-alert__actions">
          <button type="button" class="ai-btn ai-btn--sm" @click="handleResync">同步盘面</button>
          <button type="button" class="ai-btn ai-btn--sm ai-btn--primary" @click="handleModeChange('auto')">恢复自动</button>
        </div>
      </div>

      <!-- Join & Deck selection -->
      <section v-if="canJoinNow" class="ai-card">
        <h3 class="ai-card__heading">一键邀请 AI 加入本局</h3>
        <p class="ai-muted">
          创建 2 人多人游戏（With Friends）后，点击下方按钮让 AI 自动占据 2 号位并选好牌组一起合作。
        </p>
        <label class="ai-field">
          <span>AI 调查员预设牌组</span>
          <select v-model="selectedPreset" class="ai-select">
            <option value="auto">智能互补（自动匹配你的调查员）</option>
            <option v-for="preset in presets" :key="preset.id" :value="preset.id">
              {{ preset.investigatorNameZh }} — {{ preset.roleLabelZh }}
            </option>
          </select>
        </label>
        <p v-if="selectedPreset !== 'auto'" class="ai-preset-desc">
          {{ presets.find((p) => p.id === selectedPreset)?.summaryZh }}
        </p>
        <button
          type="button"
          class="ai-btn ai-btn--primary ai-btn--full"
          :disabled="joining"
          @click="handleJoin"
        >
          {{ joining ? '正在加入本局…' : '让 AI 队友加入本局' }}
        </button>
      </section>

      <!-- Active Controls when joined -->
      <template v-else-if="status">
        <section class="ai-card ai-card--compact">
          <div class="ai-investigator-row">
            <div>
              <strong>{{ status.investigatorName || '等待选择调查员…' }}</strong>
              <span v-if="status.phase" class="ai-muted"> · {{ status.phase }}</span>
            </div>
            <button type="button" class="ai-link-btn" @click="handleLeave">断开</button>
          </div>

          <div class="ai-mode-group" role="group" aria-label="AI 行动模式">
            <button
              type="button"
              class="ai-mode-btn"
              :class="{ active: status.mode === 'auto' }"
              @click="handleModeChange('auto')"
            >
              自动出牌
            </button>
            <button
              type="button"
              class="ai-mode-btn"
              :class="{ active: status.mode === 'suggest' }"
              @click="handleModeChange('suggest')"
            >
              仅提建议
            </button>
            <button
              type="button"
              class="ai-mode-btn"
              :class="{ active: status.mode === 'paused' }"
              @click="handleModeChange('paused')"
            >
              暂停
            </button>
          </div>

          <!-- Latest reasoning -->
          <div v-if="status.lastReasoning" class="ai-reasoning">
            <div class="ai-reasoning__meta">
              <span v-if="status.lastTier" class="ai-tier-pill" :class="`tier--${status.lastTier.toLowerCase()}`">
                {{ status.lastTier }}
              </span>
              <span v-if="status.lastActionLabel" class="ai-reasoning__action">
                {{ status.lastActionLabel }}
              </span>
            </div>
            <p class="ai-reasoning__text">{{ status.lastReasoning }}</p>
          </div>
        </section>

        <!-- Pending suggestion card in suggest-only mode -->
        <section v-if="status.pendingSuggestion" class="ai-card ai-card--suggest">
          <div class="ai-card__heading">
            AI 建议（{{ status.pendingSuggestion.tier }}）
          </div>
          <p class="ai-suggest-prompt">{{ status.pendingSuggestion.questionSummary }}</p>
          <p class="ai-suggest-choice">推荐：<strong>{{ status.pendingSuggestion.recommendedLabel }}</strong></p>
          <p class="ai-reasoning__text">{{ status.pendingSuggestion.reasoning }}</p>
          <button
            type="button"
            class="ai-btn ai-btn--primary ai-btn--full"
            :disabled="confirming"
            @click="handleConfirm()"
          >
            {{ confirming ? '正在执行…' : '采纳并执行此建议' }}
          </button>
          <div v-if="status.pendingSuggestion.options.length > 1" class="ai-alt-options">
            <span class="ai-muted">或让 AI 改选：</span>
            <button
              v-for="opt in status.pendingSuggestion.options.slice(0, 6)"
              :key="opt.index"
              type="button"
              class="ai-chip"
              :disabled="confirming"
              @click="handleConfirm(opt.index)"
            >
              {{ opt.label }}
            </button>
          </div>
        </section>

        <!-- Collapsible Teammate Action Summary (per-turn recaps + step timeline) -->
        <section
          v-if="reversedTurnSummaries.length || reversedRecentActions.length"
          class="ai-card ai-card--compact"
        >
          <button
            type="button"
            class="ai-accordion-toggle"
            @click="showActionSummary = !showActionSummary"
          >
            <span>
              队友行动摘要（{{ reversedTurnSummaries.length }} 轮小结 · {{ status.recentActions?.length ?? 0 }} 步）
            </span>
            <span>{{ showActionSummary ? '▾' : '▸' }}</span>
          </button>
          <div v-if="showActionSummary" class="ai-timeline-body">
            <div v-if="reversedTurnSummaries.length" class="ai-summary-list">
              <article
                v-for="ts in reversedTurnSummaries.slice(0, 4)"
                :key="ts.id"
                class="ai-turn-recap"
              >
                <div class="ai-turn-recap__meta">
                  <span class="ai-turn-recap__badge">第 {{ ts.round }} 轮 · {{ ts.phaseZh }}</span>
                </div>
                <p class="ai-turn-recap__text">{{ ts.summaryZh }}</p>
              </article>
            </div>
            <div v-if="reversedRecentActions.length" class="ai-steps-block">
              <div class="ai-mem-label">近期关键行动</div>
              <ul class="ai-steps-list">
                <li v-for="act in reversedRecentActions.slice(0, 8)" :key="act.id" class="ai-step-row">
                  <span class="ai-tier-pill" :class="`tier--${act.tier.toLowerCase()}`">{{ act.tier }}</span>
                  <span class="ai-step-phase">R{{ act.round }}·{{ act.phaseZh.slice(0, 2) }}</span>
                  <span class="ai-step-label" :title="act.reasoningZh">{{ act.compactZh }}</span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        <!-- Collapsible Tactical Memory & Stats -->
        <section class="ai-card ai-card--compact">
          <button
            type="button"
            class="ai-accordion-toggle"
            @click="showMemoryDetails = !showMemoryDetails"
          >
            <span>战术备忘 & 决策统计（{{ status.stats.totalDecisions }} 次）</span>
            <span>{{ showMemoryDetails ? '▾' : '▸' }}</span>
          </button>
          <div v-if="showMemoryDetails" class="ai-memory-body">
            <div v-if="status.tacticalMemory.activeTurnPlan" class="ai-mem-block">
              <div class="ai-mem-label">本回合计划</div>
              <div>{{ status.tacticalMemory.activeTurnPlan }}</div>
            </div>
            <div v-if="status.tacticalMemory.agreements.length" class="ai-mem-block">
              <div class="ai-mem-label">当前战术约定</div>
              <ul class="ai-mem-list">
                <li v-for="ag in status.tacticalMemory.agreements" :key="ag.id">{{ ag.summary }}</li>
              </ul>
            </div>
            <div v-if="status.tacticalMemory.deckPlaybook" class="ai-mem-block">
              <div class="ai-mem-label">双人开局配合</div>
              <div>{{ status.tacticalMemory.deckPlaybook }}</div>
            </div>
            <div class="ai-stats-grid">
              <span>L0: {{ status.stats.byTier.L0 }} ({{ status.stats.avgLatencyMs.L0 }}ms)</span>
              <span>L1: {{ status.stats.byTier.L1 }} ({{ status.stats.avgLatencyMs.L1 }}ms)</span>
              <span>L2: {{ status.stats.byTier.L2 }} ({{ status.stats.avgLatencyMs.L2 }}ms)</span>
              <span>Tokens: {{ status.stats.totalInputTokens }}/{{ status.stats.totalOutputTokens }}</span>
            </div>
            <div class="ai-muted ai-model-foot">
              S1: {{ status.models.system1 || '关闭' }} | S2: {{ status.models.system2Provider }}/{{ status.models.system2Model }}
            </div>
          </div>
        </section>
      </template>

      <!-- Tactical Chinese Chat -->
      <section class="ai-chat">
        <div class="ai-chat__header">
          <span>中文战术对话</span>
          <label class="ai-mirror-check">
            <input v-model="mirrorToLog" type="checkbox" />
            <span>同步到游戏日志</span>
          </label>
        </div>

        <div ref="chatListRef" class="ai-chat__messages">
          <div v-if="!status?.chatHistory?.length" class="ai-chat__empty">
            可以直接和 AI 讨论分工、商量走位或下达战术指令，例如：「别管这只怪，帮我闪避，我去拿书房线索」。
          </div>
          <div
            v-for="msg in status?.chatHistory ?? []"
            :key="msg.id"
            class="ai-msg"
            :class="`ai-msg--${msg.role}`"
          >
            <div class="ai-msg__bubble">{{ msg.content }}</div>
          </div>
        </div>

        <div class="ai-quick-chips">
          <button
            v-for="q in quickPrompts"
            :key="q"
            type="button"
            class="ai-chip"
            :disabled="sendingChat"
            @click="handleSendChat(q)"
          >
            {{ q }}
          </button>
        </div>

        <form class="ai-chat__form" @submit.prevent="handleSendChat()">
          <input
            v-model="chatInput"
            type="text"
            class="ai-chat__input"
            placeholder="和 AI 队友交流战术…"
            :disabled="sendingChat"
          />
          <button
            type="submit"
            class="ai-btn ai-btn--primary"
            :disabled="sendingChat || !chatInput.trim()"
          >
            {{ sendingChat ? '…' : '发送' }}
          </button>
        </form>
      </section>
    </div>
  </aside>
</template>

<style scoped lang="scss">
.ai-drawer {
  position: fixed;
  top: 44px;
  right: 0;
  bottom: 0;
  width: min(390px, 94vw);
  z-index: 950;
  display: flex;
  flex-direction: column;
  background: rgba(18, 22, 29, 0.97);
  color: #e8edf5;
  border-left: 1px solid rgba(130, 160, 195, 0.28);
  box-shadow: -8px 0 28px rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(10px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  font-size: 14px;
  line-height: 1.45;
}

.ai-drawer__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(25, 32, 43, 0.95);
  flex-shrink: 0;
}

.ai-drawer__title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ai-drawer__title {
  font-weight: 700;
  font-size: 15px;
  color: #f4f7fb;
}

.ai-drawer__header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ai-icon-btn {
  min-width: 36px;
  min-height: 36px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
  font-size: 15px;
  cursor: pointer;
}

.ai-icon-btn:hover {
  background: rgba(255, 255, 255, 0.14);
}

.ai-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.badge--ready { background: rgba(34, 197, 94, 0.2); color: #86efac; }
.badge--l1 { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; }
.badge--l2 { background: rgba(245, 158, 11, 0.24); color: #fcd34d; }
.badge--thinking { background: rgba(148, 163, 184, 0.22); color: #cbd5e1; }
.badge--suggest { background: rgba(129, 140, 248, 0.24); color: #c7d2fe; }
.badge--warn { background: rgba(249, 115, 22, 0.24); color: #fdba74; }
.badge--error { background: rgba(239, 68, 68, 0.24); color: #fca5a5; }
.badge--idle, .badge--offline { background: rgba(100, 116, 139, 0.24); color: #cbd5e1; }

.ai-drawer__empty {
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-drawer__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  overflow-y: auto;
}

.ai-card {
  background: rgba(30, 38, 50, 0.85);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.ai-card--compact {
  padding: 10px 12px;
}

.ai-card--suggest {
  border-color: rgba(129, 140, 248, 0.45);
  background: rgba(35, 42, 68, 0.9);
}

.ai-card__heading {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #f1f5f9;
}

.ai-muted {
  color: #94a3b8;
  font-size: 12px;
  margin: 0;
}

.ai-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: #cbd5e1;
}

.ai-select {
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: #141922;
  color: #f8fafc;
  font-size: 13px;
}

.ai-preset-desc {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
  background: rgba(15, 23, 42, 0.55);
  padding: 6px 8px;
  border-radius: 6px;
}

.ai-btn {
  min-height: 40px;
  padding: 8px 14px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
  font-weight: 600;
  font-size: 13px;
  cursor: pointer;
}

.ai-btn--sm {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 12px;
}

.ai-btn--primary {
  background: #2b6cb0;
  border-color: #3b82f6;
  color: #ffffff;
}

.ai-btn--primary:hover:not(:disabled) {
  background: #3182ce;
}

.ai-btn--full {
  width: 100%;
}

.ai-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ai-investigator-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ai-link-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  font-size: 12px;
  cursor: pointer;
  padding: 4px 6px;
}

.ai-link-btn:hover {
  color: #f87171;
}

.ai-mode-group {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.ai-mode-btn {
  min-height: 36px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(15, 23, 42, 0.65);
  color: #cbd5e1;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ai-mode-btn.active {
  background: #2b6cb0;
  border-color: #60a5fa;
  color: #ffffff;
}

.ai-reasoning {
  background: rgba(15, 23, 42, 0.6);
  border-radius: 7px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ai-reasoning__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.ai-tier-pill {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 700;
}

.tier--l0 { background: #334155; color: #e2e8f0; }
.tier--l1 { background: #0369a1; color: #e0f2fe; }
.tier--l2 { background: #b45309; color: #fef3c7; }

.ai-reasoning__action {
  color: #93c5fd;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-reasoning__text {
  margin: 0;
  font-size: 12.5px;
  color: #dbe4f0;
}

.ai-suggest-prompt,
.ai-suggest-choice {
  margin: 0;
  font-size: 13px;
}

.ai-alt-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.ai-accordion-toggle {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  background: transparent;
  border: none;
  color: #cbd5e1;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 0;
}

.ai-timeline-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding-top: 8px;
  max-height: 220px;
  overflow-y: auto;
}

.ai-summary-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-turn-recap {
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 6px;
  padding: 6px 8px;
}

.ai-turn-recap__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 3px;
}

.ai-turn-recap__badge {
  font-size: 11px;
  font-weight: 700;
  color: #93c5fd;
}

.ai-turn-recap__text {
  margin: 0;
  font-size: 12px;
  color: #e2e8f0;
  line-height: 1.45;
}

.ai-steps-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ai-step-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #dbe4f0;
}

.ai-step-phase {
  color: #94a3b8;
  font-size: 11px;
  flex-shrink: 0;
}

.ai-step-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-memory-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  color: #d8e1ee;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding-top: 8px;
}

.ai-mem-label {
  font-weight: 700;
  color: #93c5fd;
  margin-bottom: 2px;
}

.ai-mem-list {
  margin: 0;
  padding-left: 16px;
}

.ai-stats-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 4px;
  font-size: 11.5px;
  color: #94a3b8;
}

.ai-model-foot {
  font-size: 11px;
  word-break: break-all;
}

.ai-alert {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ai-alert--error {
  background: rgba(185, 28, 28, 0.25);
  border: 1px solid rgba(248, 113, 113, 0.45);
  color: #fecaca;
}

.ai-alert--warn {
  background: rgba(180, 83, 9, 0.25);
  border: 1px solid rgba(251, 146, 60, 0.45);
  color: #fed7aa;
}

.ai-alert__actions {
  display: flex;
  gap: 8px;
}

.ai-chat {
  flex: 1;
  min-height: 220px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: rgba(24, 30, 40, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 10px;
  padding: 10px;
}

.ai-chat__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 700;
}

.ai-mirror-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 400;
  color: #94a3b8;
  cursor: pointer;
}

.ai-chat__messages {
  flex: 1;
  min-height: 110px;
  max-height: 36vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 4px;
}

.ai-chat__empty {
  font-size: 12px;
  color: #94a3b8;
  padding: 8px 4px;
}

.ai-msg {
  display: flex;
}

.ai-msg--user {
  justify-content: flex-end;
}

.ai-msg--assistant {
  justify-content: flex-start;
}

.ai-msg--system {
  justify-content: center;
}

.ai-msg__bubble {
  max-width: 88%;
  padding: 7px 10px;
  border-radius: 10px;
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-word;
}

.ai-msg--user .ai-msg__bubble {
  background: #2563eb;
  color: #ffffff;
  border-bottom-right-radius: 3px;
}

.ai-msg--assistant .ai-msg__bubble {
  background: rgba(51, 65, 85, 0.85);
  color: #f1f5f9;
  border-bottom-left-radius: 3px;
}

.ai-msg--system .ai-msg__bubble {
  background: rgba(148, 163, 184, 0.14);
  color: #94a3b8;
  font-size: 11.5px;
  max-width: 96%;
}

.ai-quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.ai-chip {
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(15, 23, 42, 0.7);
  color: #cbd5e1;
  font-size: 11.5px;
  cursor: pointer;
}

.ai-chip:hover:not(:disabled) {
  border-color: #60a5fa;
  color: #ffffff;
}

.ai-chat__form {
  display: flex;
  gap: 6px;
}

.ai-chat__input {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #11161f;
  color: #f8fafc;
  font-size: 13.5px;
}

.ai-chat__input:focus {
  outline: none;
  border-color: #60a5fa;
}
</style>
