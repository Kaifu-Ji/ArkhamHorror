export type AiPlayMode = 'auto' | 'suggest' | 'paused'
export type AiBrainTier = 'L0' | 'L1' | 'L2'
export type AiSessionActivity =
  | 'idle'
  | 'connecting'
  | 'thinking_l1'
  | 'planning_l2'
  | 'awaiting_confirm'
  | 'awaiting_human'
  | 'paused_unsupported'
  | 'error'

export interface AiPresetDeck {
  id: string
  investigatorCode: string
  investigatorNameZh: string
  investigatorNameEn: string
  role: string
  roleLabelZh: string
  summaryZh: string
}

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
  mirroredToLog?: boolean
  tier?: AiBrainTier
}

export interface AiTacticalAgreement {
  id: string
  summary: string
  sourceMessage: string
  createdAt: string
  active: boolean
}

export interface AiPendingSuggestion {
  id: string
  scenarioSteps: number
  questionSummary: string
  options: Array<{ index: number; label: string }>
  recommendedLabel: string
  reasoning: string
  tier: AiBrainTier
  confidence: number | null
  createdAt: string
}

export interface AiDecisionStats {
  totalDecisions: number
  byTier: Record<AiBrainTier, number>
  avgLatencyMs: Record<AiBrainTier, number>
  totalInputTokens: number
  totalOutputTokens: number
  escalations: number
}

export interface AiRecordedAction {
  id: string
  timestamp: string
  round: number
  phase: string
  phaseZh: string
  scenarioSteps: number
  tier: AiBrainTier
  category: string
  labelZh: string
  compactZh: string
  reasoningZh: string
}

export interface AiTurnSummaryEntry {
  id: string
  timestamp: string
  round: number
  phase: string
  phaseZh: string
  investigatorName: string
  summaryZh: string
  actions: string[]
}

export interface AiSessionStatus {
  gameId: string
  connected: boolean
  joined: boolean
  playerId: string | null
  investigatorId: string | null
  investigatorName: string | null
  presetDeckId: string
  mode: AiPlayMode
  activity: AiSessionActivity
  lastReasoning: string
  lastTier: AiBrainTier | null
  lastActionLabel: string | null
  lastError: string | null
  unsupportedNotice: string | null
  pendingSuggestion: AiPendingSuggestion | null
  scenarioSteps: number
  phase: string | null
  gameState: string | null
  tacticalMemory: {
    scenarioGoal: string
    deckPlaybook: string
    activeTurnPlan: string
    agreements: AiTacticalAgreement[]
  }
  recentActions?: AiRecordedAction[]
  turnSummaries?: AiTurnSummaryEntry[]
  chatHistory: AiChatMessage[]
  stats: AiDecisionStats
  models: {
    system1: string | null
    system2Provider: string
    system2Model: string
  }
}

export interface AiHealthInfo {
  ok: boolean
  cardsLoadedEn: number
  cardsLoadedZh: number
  system1Enabled: boolean
  system2Configured: boolean
  models: {
    system1: string | null
    system2Provider: string
    system2Model: string
  }
}

const AI_API_BASE = (import.meta.env.VITE_AI_API_BASE || '/ai-api').replace(/\/+$/, '')

async function fetchJson<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${AI_API_BASE}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    })
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        const data = (await res.json()) as { error?: string }
        if (data?.error) msg = data.error
      } catch {
        // ignore non-json error body
      }
      throw new Error(msg)
    }
    return (await res.json()) as T
  } finally {
    window.clearTimeout(timer)
  }
}

export async function checkAiHealth(): Promise<AiHealthInfo | null> {
  try {
    const data = await fetchJson<AiHealthInfo>('/health', { method: 'GET' }, 3000)
    return data?.ok ? data : null
  } catch {
    return null
  }
}

export async function fetchAiPresets(): Promise<AiPresetDeck[]> {
  const data = await fetchJson<{ presets: AiPresetDeck[] }>('/presets', { method: 'GET' }, 5000)
  return data.presets ?? []
}

export async function fetchAiStatus(gameId: string): Promise<AiSessionStatus | null> {
  try {
    return await fetchJson<AiSessionStatus>(`/games/${encodeURIComponent(gameId)}/status`, { method: 'GET' }, 5000)
  } catch {
    return null
  }
}

export async function joinAiTeammate(
  gameId: string,
  presetDeckId: string,
  mode: AiPlayMode = 'auto',
): Promise<AiSessionStatus> {
  return fetchJson<AiSessionStatus>(
    `/games/${encodeURIComponent(gameId)}/join`,
    {
      method: 'POST',
      body: JSON.stringify({ presetDeckId, mode }),
    },
    20000,
  )
}

export async function setAiMode(gameId: string, mode: AiPlayMode): Promise<AiSessionStatus> {
  return fetchJson<AiSessionStatus>(`/games/${encodeURIComponent(gameId)}/mode`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  })
}

export async function confirmAiSuggestion(
  gameId: string,
  choiceIndex?: number,
): Promise<AiSessionStatus> {
  return fetchJson<AiSessionStatus>(`/games/${encodeURIComponent(gameId)}/confirm`, {
    method: 'POST',
    body: JSON.stringify(choiceIndex !== undefined ? { choiceIndex } : {}),
  })
}

export async function resyncAiTeammate(gameId: string): Promise<AiSessionStatus> {
  return fetchJson<AiSessionStatus>(`/games/${encodeURIComponent(gameId)}/resync`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function sendAiChat(
  gameId: string,
  message: string,
  mirrorToLog = true,
): Promise<{ replyZh: string; agreementAdded: string | null; status: AiSessionStatus }> {
  return fetchJson(
    `/games/${encodeURIComponent(gameId)}/chat`,
    {
      method: 'POST',
      body: JSON.stringify({ message, mirrorToLog }),
    },
    45000,
  )
}

export async function leaveAiTeammate(gameId: string): Promise<void> {
  await fetchJson(`/games/${encodeURIComponent(gameId)}`, { method: 'DELETE' })
}

export function subscribeAiEvents(
  gameId: string,
  onStatus: (status: AiSessionStatus) => void,
  onDisconnect?: () => void,
): () => void {
  const es = new EventSource(`${AI_API_BASE}/games/${encodeURIComponent(gameId)}/events`)
  es.addEventListener('status', (evt) => {
    try {
      const parsed = JSON.parse((evt as MessageEvent).data) as AiSessionStatus
      onStatus(parsed)
    } catch {
      // ignore malformed frame
    }
  })
  es.onerror = () => {
    onDisconnect?.()
  }
  return () => {
    es.close()
  }
}
