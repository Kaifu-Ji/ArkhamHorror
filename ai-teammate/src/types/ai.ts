import type { AnswerPayload } from './arkham.js';

export type BrainTier = 'L0' | 'L1' | 'L2';

export type PlayMode = 'auto' | 'suggest' | 'paused';

export type SessionActivity =
  | 'idle'
  | 'connecting'
  | 'thinking_l1'
  | 'planning_l2'
  | 'awaiting_confirm'
  /** A shared prompt (story, turn order, act advance, campaign step) is left for the human to trigger. */
  | 'awaiting_human'
  | 'paused_unsupported'
  | 'error';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  mirroredToLog?: boolean;
  fromAiPartner?: boolean;
  tier?: BrainTier;
}

export interface TacticalAgreement {
  id: string;
  summary: string;
  sourceMessage: string;
  createdAt: string;
  active: boolean;
}

export interface RecordedAction {
  id: string;
  timestamp: string;
  round: number;
  phase: string;
  phaseZh: string;
  scenarioSteps: number;
  tier: BrainTier;
  category: string;
  labelZh: string;
  compactZh: string;
  reasoningZh: string;
}

export interface TurnSummaryEntry {
  id: string;
  timestamp: string;
  round: number;
  phase: string;
  phaseZh: string;
  investigatorName: string;
  summaryZh: string;
  actions: string[];
}

export interface RoundPriorityStack {
  situationBrief: string;
  priorities: [string, string, string];
  resignPolicy: 'DO_NOT_RESIGN' | 'RESIGN_IF_LETHAL' | 'SAFE_RESIGN_OK';
}

export interface TacticalMemory {
  gameId: string;
  scenarioName: string;
  aiInvestigatorCode: string;
  aiInvestigatorName: string;
  partnerInvestigatorCode: string;
  partnerInvestigatorName: string;
  scenarioGoal: string;
  deckPlaybook: string;
  pilotingGuideEn?: string;
  activeTurnPlan: string;
  activeTurnPlanRound: number;
  activeTurnPlanBoardKey?: string;
  openingPlaybookAttempted?: boolean;
  roundAssessment?: { key: string; boardKey: string; round?: number; tried?: string[]; priority?: RoundPriorityStack };
  agreements: TacticalAgreement[];
  chatHistory: ChatMessage[];
  recentActions: RecordedAction[];
  turnSummaries: TurnSummaryEntry[];
  lastReasoning: string;
  lastTier: BrainTier | null;
  updatedAt: string;
}

export interface DecisionLogEntry {
  timestamp: string;
  gameId: string;
  scenarioSteps: number;
  phase: string;
  questionTag: string;
  questionCategory: string;
  optionCount: number;
  tier: BrainTier;
  selectedSummary: string;
  answerPayload: AnswerPayload;
  latencyMs: number;
  confidence: number | null;
  escalationReason: string | null;
  reasoning: string;
  /** Internal English rationale from the deciding tier (L2 reason_en / engine reason). */
  reasonEn?: string;
  usage: TokenUsage | null;
  model: string | null;
  autoSubmitted: boolean;
}

export interface PendingSuggestion {
  id: string;
  scenarioSteps: number;
  questionSummary: string;
  options: Array<{ index: number; label: string; detail?: string }>;
  recommendedLabel: string;
  reasoning: string;
  /** Internal English rationale from the deciding tier (L2 reason_en / engine reason). */
  reasonEn?: string;
  tier: BrainTier;
  confidence: number | null;
  answerPayload: AnswerPayload;
  createdAt: string;
}

export interface DecisionStatsSummary {
  totalDecisions: number;
  byTier: Record<BrainTier, number>;
  avgLatencyMs: Record<BrainTier, number>;
  totalInputTokens: number;
  totalOutputTokens: number;
  escalations: number;
}

export interface SessionStatusSnapshot {
  gameId: string;
  connected: boolean;
  joined: boolean;
  playerId: string | null;
  investigatorId: string | null;
  investigatorName: string | null;
  presetDeckId: string;
  mode: PlayMode;
  activity: SessionActivity;
  lastReasoning: string;
  lastTier: BrainTier | null;
  lastActionLabel: string | null;
  lastError: string | null;
  unsupportedNotice: string | null;
  pendingSuggestion: PendingSuggestion | null;
  scenarioSteps: number;
  phase: string | null;
  gameState: string | null;
  tacticalMemory: {
    scenarioGoal: string;
    deckPlaybook: string;
    activeTurnPlan: string;
    agreements: TacticalAgreement[];
  };
  recentActions: RecordedAction[];
  turnSummaries: TurnSummaryEntry[];
  chatHistory: ChatMessage[];
  stats: DecisionStatsSummary;
  models: {
    system1: string | null;
    system2Provider: string;
    system2Model: string;
  };
}
