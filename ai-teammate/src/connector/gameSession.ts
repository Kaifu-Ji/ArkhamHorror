import crypto from 'node:crypto';
import WebSocket from 'ws';
import type { AppConfig } from '../config.js';
import type { AnswerPayload, ArkhamDBDecklist, RawGame, RawQuestion } from '../types/arkham.js';
import type {
  BrainTier,
  PendingSuggestion,
  PlayMode,
  SessionActivity,
  SessionStatusSnapshot,
} from '../types/ai.js';
import { CardDb } from '../data/cardDb.js';
import { getPresetDeck, recommendPartnerDeck } from '../data/presetDecks.js';
import { serializeGameState, type SerializedGameState } from '../translator/stateSerializer.js';
import { decideLive } from '../brain/liveDecision.js';
import { RoundTracker } from '../translator/roundTracker.js';
import { SharedBlackboard } from '../brain/heuristic/blackboard.js';
import { formatQuestion, type FormattedQuestion } from '../translator/choiceFormatter.js';
import { DecisionRouter } from '../brain/decisionRouter.js';
import { TacticalMemoryStore } from '../memory/tacticalMemory.js';
import { DecisionLogger } from '../memory/decisionLogger.js';
import {
  TurnNarrator,
  compactActionLabel,
  isMeaningfulAction,
  type FlushedTurnSummary,
} from '../memory/turnNarrator.js';
import { ArkhamApiClient } from './arkhamApi.js';

export type StatusListener = (snapshot: SessionStatusSnapshot) => void;

export class AiGameSession {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private closed = false;

  private connected = false;
  private joined = false;
  private playerId: string | null = null;
  private latestGame: RawGame | null = null;
  private latestState: SerializedGameState | null = null;
  private lastScenarioSteps = -1;

  private presetDeckId: string;
  private selectedDeck?: ArkhamDBDecklist;
  private mode: PlayMode;
  private modeBeforeUnsupported: PlayMode | null = null;
  private activity: SessionActivity = 'idle';
  private lastActionLabel: string | null = null;
  private lastError: string | null = null;
  private unsupportedNotice: string | null = null;
  private pendingSuggestion: PendingSuggestion | null = null;
  private pendingFormattedQuestion: FormattedQuestion | null = null;

  private handlingQuestionKey: string | null = null;
  private lastSubmittedQuestionKey: string | null = null;
  private notifiedWaitingForPartnerDeck = false;
  private readonly narrator = new TurnNarrator();
  private readonly blackboard = new SharedBlackboard();
  private readonly rounds = new RoundTracker();

  constructor(
    readonly gameId: string,
    private readonly config: AppConfig,
    private readonly api: ArkhamApiClient,
    private readonly db: CardDb,
    private readonly router: DecisionRouter,
    private readonly memoryStore: TacticalMemoryStore,
    private readonly decisionLogger: DecisionLogger,
    private readonly onStatusChange: StatusListener,
    options?: { presetDeckId?: string; mode?: PlayMode },
  ) {
    this.presetDeckId = options?.presetDeckId || 'auto';
    this.mode = options?.mode || 'auto';
  }

  async start(): Promise<SessionStatusSnapshot> {
    this.closed = false;
    this.activity = 'connecting';
    this.lastError = null;
    this.emitStatus();

    try {
      await this.api.ensureAuthenticated();
      // Attempt join (idempotent on backend if bot already has a seat or game is already active with bot seated)
      try {
        await this.api.joinGame(this.gameId);
      } catch (joinErr) {
        console.warn(`[AiGameSession:${this.gameId}] joinGame returned non-200 (may already be seated):`, joinErr);
      }

      const fetched = await this.api.fetchGame(this.gameId);
      this.playerId = fetched.playerId;
      this.joined = true;
      this.memoryStore.appendChat(
        this.gameId,
        'system',
        'AI 队友已加入本局并建立连接，随时可以在下方和我沟通战术！',
      );
      this.connectWebSocket();
      this.handleIncomingGame(fetched.game);
      return this.getStatus();
    } catch (err) {
      this.activity = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitStatus();
      throw err;
    }
  }

  stop(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.activity = 'idle';
    this.emitStatus();
  }

  private getCurrentMode(): PlayMode {
    return this.mode;
  }

  setMode(newMode: PlayMode): SessionStatusSnapshot {
    const prev = this.mode;
    this.mode = newMode;
    this.modeBeforeUnsupported = null;
    this.unsupportedNotice = null;
    if (newMode === 'paused') {
      this.activity = 'idle';
    } else if (newMode === 'auto') {
      if (this.pendingSuggestion) {
        void this.confirmSuggestion();
        return this.getStatus();
      }
      if (this.latestGame && (prev !== 'auto' || this.activity === 'paused_unsupported')) {
        this.lastSubmittedQuestionKey = null;
        this.scheduleQuestionCheck(this.latestGame);
      }
    } else if (newMode === 'suggest' && (prev === 'paused' || this.activity === 'paused_unsupported') && this.latestGame) {
      this.lastSubmittedQuestionKey = null;
      this.scheduleQuestionCheck(this.latestGame);
    }
    this.emitStatus();
    return this.getStatus();
  }

  setPresetDeck(presetDeckId: string): void {
    this.presetDeckId = presetDeckId;
    this.emitStatus();
    if (this.latestGame) {
      this.scheduleQuestionCheck(this.latestGame);
    }
  }

  async resync(): Promise<SessionStatusSnapshot> {
    const fetched = await this.api.fetchGame(this.gameId);
    this.playerId = fetched.playerId;
    this.joined = true;
    this.lastSubmittedQuestionKey = null;
    this.handlingQuestionKey = null;
    this.pendingSuggestion = null;
    // If the session was auto-paused by an unsupported prompt, restore its prior mode so a
    // reconnect/resync (or updated code) can immediately process the pending question.
    if (this.activity === 'paused_unsupported' || this.unsupportedNotice) {
      this.mode = this.modeBeforeUnsupported ?? 'auto';
      this.modeBeforeUnsupported = null;
      this.unsupportedNotice = null;
      this.activity = 'idle';
    }
    this.handleIncomingGame(fetched.game);
    return this.getStatus();
  }

  async confirmSuggestion(overrideChoiceIndex?: number): Promise<SessionStatusSnapshot> {
    const suggestion = this.pendingSuggestion;
    const formatted = this.pendingFormattedQuestion;
    if (!suggestion) {
      return this.getStatus();
    }

    let payload: AnswerPayload = suggestion.answerPayload;
    let labelZh = suggestion.recommendedLabel;

    if (
      typeof overrideChoiceIndex === 'number' &&
      formatted?.kind === 'choice' &&
      formatted.options.some((o) => o.answerIndex === overrideChoiceIndex)
    ) {
      payload = formatted.buildAnswer(overrideChoiceIndex);
      labelZh =
        formatted.options.find((o) => o.answerIndex === overrideChoiceIndex)?.labelZh ?? labelZh;
    }

    this.pendingSuggestion = null;
    this.pendingFormattedQuestion = null;
    if (this.latestGame && this.latestState && formatted) {
      this.trackSubmittedDecision(
        this.latestGame,
        this.latestState,
        formatted,
        payload,
        labelZh,
        suggestion.reasoning,
        suggestion.tier,
      );
    } else {
      this.lastActionLabel = labelZh;
    }
    this.activity = 'idle';
    this.emitStatus();

    await this.sendAnswerPayload(payload);
    return this.getStatus();
  }

  async chat(message: string, mirrorToLog?: boolean): Promise<{
    replyZh: string;
    agreementAdded: string | null;
    status: SessionStatusSnapshot;
  }> {
    const prevActivity = this.activity;
    this.activity = 'planning_l2';
    this.emitStatus();

    try {
      const result = await this.router.handleUserChat(
        this.gameId,
        message,
        this.latestState,
      );

      const shouldMirror = mirrorToLog ?? this.config.mirrorChatToGameLog;
      const aiInvId = this.latestState?.aiInvestigatorId;
      if (shouldMirror && aiInvId) {
        const line = result.inGameCalloutZh || result.replyZh.slice(0, 120);
        void this.api.sayInGameLog(this.gameId, aiInvId, line);
      }

      return {
        replyZh: result.replyZh,
        agreementAdded: result.agreementAdded,
        status: this.getStatus(),
      };
    } finally {
      this.activity = prevActivity === 'planning_l2' ? 'idle' : prevActivity;
      this.emitStatus();
    }
  }

  getStatus(): SessionStatusSnapshot {
    const mem = this.memoryStore.getOrCreate(this.gameId);
    return {
      gameId: this.gameId,
      connected: this.connected,
      joined: this.joined,
      playerId: this.playerId,
      investigatorId: this.latestState?.aiInvestigatorId ?? null,
      investigatorName:
        this.latestState?.aiInvestigatorNameZh ?? (mem.aiInvestigatorName || null),
      presetDeckId: this.presetDeckId,
      mode: this.mode,
      activity: this.activity,
      lastReasoning: mem.lastReasoning,
      lastTier: mem.lastTier as BrainTier | null,
      lastActionLabel: this.lastActionLabel,
      lastError: this.lastError,
      unsupportedNotice: this.unsupportedNotice,
      pendingSuggestion: this.pendingSuggestion,
      scenarioSteps: this.latestGame?.scenarioSteps ?? 0,
      phase: this.latestState?.phaseZh ?? this.latestGame?.phase ?? null,
      gameState: this.latestGame?.gameState?.tag ?? null,
      tacticalMemory: {
        scenarioGoal: mem.scenarioGoal,
        deckPlaybook: mem.deckPlaybook,
        activeTurnPlan: mem.activeTurnPlan,
        agreements: mem.agreements.filter((a) => a.active),
      },
      recentActions: mem.recentActions.slice(-25),
      turnSummaries: mem.turnSummaries.slice(-12),
      chatHistory: mem.chatHistory.slice(-30),
      stats: this.decisionLogger.getStats(this.gameId),
      models: this.router.modelsInfo,
    };
  }

  private emitStatus(): void {
    this.onStatusChange(this.getStatus());
  }

  private connectWebSocket(): void {
    if (this.closed) return;
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    const token = this.api.getToken();
    if (!token) {
      this.scheduleReconnect();
      return;
    }

    const wsUrl = `${this.config.arkhamWsBaseUrl}/api/v1/arkham/games/${this.gameId}?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on('open', () => {
      const wasReconnect = this.reconnectAttempts > 0;
      this.connected = true;
      this.reconnectAttempts = 0;
      this.lastError = null;
      if (this.activity === 'connecting') this.activity = 'idle';
      this.emitStatus();
      if (wasReconnect) {
        void this.resync().catch((e) => console.warn('[AiGameSession] Resync after reconnect failed:', e));
      }
    });

    ws.on('message', (data) => {
      try {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        const msg = JSON.parse(text) as { tag?: string; contents?: unknown };
        this.handleServerMessage(msg);
      } catch (err) {
        console.warn(`[AiGameSession:${this.gameId}] Failed to parse WS message:`, err);
      }
    });

    ws.on('close', () => {
      this.connected = false;
      this.emitStatus();
      if (!this.closed) this.scheduleReconnect();
    });

    ws.on('error', (err) => {
      console.warn(`[AiGameSession:${this.gameId}] WebSocket error:`, err.message);
      this.lastError = `WebSocket 连接异常：${err.message}`;
      this.emitStatus();
    });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectAttempts++;
    const delayMs = Math.min(15_000, 1000 * Math.pow(1.6, Math.min(this.reconnectAttempts, 6)));
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.closed) return;
      try {
        await this.api.ensureAuthenticated();
      } catch {
        // retry on next tick
      }
      this.connectWebSocket();
    }, delayMs);
  }

  private handleServerMessage(msg: { tag?: string; contents?: unknown }): void {
    if (!msg || !msg.tag) return;
    switch (msg.tag) {
      case 'GameUpdate': {
        const gameObj =
          typeof msg.contents === 'string'
            ? (JSON.parse(msg.contents) as RawGame)
            : (msg.contents as RawGame);
        if (gameObj && typeof gameObj === 'object') {
          this.handleIncomingGame(gameObj);
        }
        return;
      }
      case 'GameError': {
        const errText = String(msg.contents ?? 'Unknown GameError');
        this.lastError = `引擎报错：${errText}`;
        console.warn(`[AiGameSession:${this.gameId}] GameError: ${errText}`);
        // Clear dedupe on stale question error and resync
        if (/stale/i.test(errText)) {
          this.lastSubmittedQuestionKey = null;
          void this.resync().catch(() => {});
        }
        this.emitStatus();
        return;
      }
      case 'RoomClosed': {
        this.memoryStore.appendChat(this.gameId, 'system', '房间已关闭，AI 队友已断开连接。');
        this.stop();
        return;
      }
      default:
        return;
    }
  }

  private handleIncomingGame(game: RawGame): void {
    const prevSteps = this.lastScenarioSteps;
    const prevPhase = this.latestGame?.phase;
    const isScenarioTransition = prevPhase === 'CampaignPhase' && game.phase !== 'CampaignPhase';
    const isUndo = prevSteps >= 0 && game.scenarioSteps < prevSteps && !isScenarioTransition;

    this.latestGame = game;
    this.lastScenarioSteps = game.scenarioSteps;

    if (this.playerId) {
      this.latestState = serializeGameState(game, this.playerId, this.db, this.selectedDeck, this.rounds.observe(game));
      this.memoryStore.updateIdentity(this.gameId, {
        scenarioName: this.latestState.scenarioNameZh,
        aiInvestigatorCode: this.latestState.aiInvestigatorCode ?? undefined,
        aiInvestigatorName: this.latestState.aiInvestigatorNameZh,
        partnerInvestigatorCode: this.latestState.partnerInvestigatorCode ?? undefined,
        partnerInvestigatorName: this.latestState.partnerInvestigatorNameZh,
      });
    }

    if (isUndo) {
      this.pendingSuggestion = null;
      this.pendingFormattedQuestion = null;
      this.handlingQuestionKey = null;
      this.lastSubmittedQuestionKey = null;
      this.unsupportedNotice = null;
      this.narrator.reset();
      this.memoryStore.appendChat(
        this.gameId,
        'system',
        `检测到撤回操作（步数回到 ${game.scenarioSteps}），AI 已同步最新盘面。`,
      );
    } else if (this.playerId) {
      const flushed = this.narrator.observeGame(game, this.playerId, this.db);
      if (flushed) {
        this.publishTurnSummary(flushed, this.latestState?.aiInvestigatorId ?? null);
      }
    }

    // Clear stale pending suggestion if question changed or disappeared
    if (this.pendingSuggestion && this.pendingSuggestion.scenarioSteps !== game.scenarioSteps) {
      this.pendingSuggestion = null;
      this.pendingFormattedQuestion = null;
    }

    this.emitStatus();
    this.scheduleQuestionCheck(game);
  }

  private scheduleQuestionCheck(game: RawGame): void {
    if (this.closed || !this.playerId) return;
    if (game.gameState?.tag === 'IsOver') {
      this.activity = 'idle';
      this.emitStatus();
      return;
    }

    const rawQuestion: RawQuestion | undefined = game.question?.[this.playerId];
    if (!rawQuestion) {
      if (this.activity !== 'error') this.activity = 'idle';
      this.emitStatus();
      return;
    }

    const qKey = `${game.scenarioSteps}:${JSON.stringify(rawQuestion)}`;
    if (this.handlingQuestionKey === qKey || this.lastSubmittedQuestionKey === qKey) {
      return;
    }

    if (this.mode === 'paused') {
      this.activity = 'idle';
      this.emitStatus();
      return;
    }

    void this.processQuestion(game, rawQuestion, qKey);
  }

  private async processQuestion(
    game: RawGame,
    rawQuestion: RawQuestion,
    qKey: string,
  ): Promise<void> {
    if (!this.playerId) return;
    this.handlingQuestionKey = qKey;

    try {
      const state = this.latestState ?? serializeGameState(game, this.playerId, this.db, this.selectedDeck, this.rounds.observe(game));
      const formatted = formatQuestion(rawQuestion, game, this.playerId, this.db);

      // 1. Unsupported rare Question -> pause gracefully, notify user, never soft-lock
      if (formatted.kind === 'unsupported') {
        if (this.mode !== 'paused') {
          this.modeBeforeUnsupported = this.mode;
        }
        this.mode = 'paused';
        this.activity = 'paused_unsupported';
        this.unsupportedNotice = formatted.reasonZh;
        this.memoryStore.appendChat(this.gameId, 'system', formatted.reasonZh);
        this.emitStatus();
        return;
      }

      // 2. Deck selection (ChooseDeck / ChooseJoinDeck)
      if (formatted.kind === 'deck') {
        const seatedInvestigators = Object.values(game.investigators ?? {});
        const existingCodes = [
          ...seatedInvestigators.map((i) => i.cardCode),
          ...formatted.usedInvestigators,
        ];
        const partnerHints = seatedInvestigators.map((i) => ({
          cardCode: i.cardCode,
          classSymbol: i.class ?? null,
          combat: i.combat ?? null,
          intellect: i.intellect ?? null,
        }));
        const otherPlayersChoosingDeck = Object.entries(game.question ?? {}).some(
          ([pid, q]) => pid !== this.playerId && (q?.tag === 'ChooseDeck' || q?.tag === 'ChooseJoinDeck'),
        );

        // In "auto" complementary mode, wait for the human teammate to pick their deck first
        // so AI can pick the ideal complementary partner with zero duplicate-investigator collision!
        if (this.presetDeckId === 'auto' && existingCodes.length === 0 && otherPlayersChoosingDeck) {
          if (!this.notifiedWaitingForPartnerDeck) {
            this.notifiedWaitingForPartnerDeck = true;
            this.memoryStore.appendChat(
              this.gameId,
              'assistant',
              '等你先选好你的调查员，我会按职阶自动为你匹配互补搭档（守护者/战斗型配黛西，探求者/线索型配罗兰）！',
              { tier: 'L0' },
            );
          }
          this.activity = 'idle';
          this.emitStatus();
          return;
        }

        const chosenPreset =
          this.presetDeckId === 'auto'
            ? recommendPartnerDeck(existingCodes, { partners: partnerHints, cardDb: this.db })
            : getPresetDeck(this.presetDeckId);

        // Avoid duplicate investigator collision if user picked the same one
        const takenSet = new Set(existingCodes.map((c) => c.replace(/^c/, '')));
        const finalPreset = takenSet.has(chosenPreset.investigatorCode)
          ? recommendPartnerDeck(existingCodes, { partners: partnerHints, cardDb: this.db })
          : chosenPreset;

        this.presetDeckId = finalPreset.id;
        this.selectedDeck = finalPreset.decklist;
        const payload = formatted.buildAnswer(finalPreset.decklist);
        this.lastActionLabel = `选择牌组：${finalPreset.investigatorNameZh}`;
        this.memoryStore.recordDecisionReasoning(
          this.gameId,
          `已选择预设牌组「${finalPreset.investigatorNameZh}」（${finalPreset.roleLabelZh}），与你搭档开局！`,
          'L0',
        );
        this.memoryStore.appendChat(
          this.gameId,
          'assistant',
          `我选择了「${finalPreset.investigatorNameZh}」（${finalPreset.roleLabelZh}）与你组队：${finalPreset.summaryZh}`,
          { tier: 'L0' },
        );
        this.lastSubmittedQuestionKey = qKey;
        this.emitStatus();
        await this.sendAnswerPayload(payload);
        return;
      }

      // 3. Empty choices guard (e.g. parked Read waiting on lead investigator)
      if (formatted.kind === 'choice' && formatted.options.length === 0) {
        this.activity = 'idle';
        this.emitStatus();
        return;
      }

      // 4. Route through L0 -> L1 -> L2 Brain
      const isAuto = this.mode === 'auto';
      const live = await decideLive({
        mode: this.config.decisionMode, router: this.router, memoryId: this.gameId, game, playerId: this.playerId,
        db: this.db, state, question: formatted, autoSubmitted: isAuto, blackboard: this.blackboard, partnerKind: 'human',
        hooks: {
          onActivityChange: (act) => {
            this.activity = act;
            this.emitStatus();
          },
        },
      });

      // Re-verify board hasn't moved while model was thinking (stale protection!)
      if (this.closed || this.latestGame?.scenarioSteps !== game.scenarioSteps) {
        return;
      }
      // Shared prompts the human also sees are theirs to trigger; never answer them for the table.
      if (live.hold === 'wait') {
        this.activity = 'awaiting_human';
        this.emitStatus();
        return;
      }
      const outcome = live;

      const enterSuggestMode = () => {
        this.pendingFormattedQuestion = formatted;
        this.pendingSuggestion = {
          id: crypto.randomUUID(),
          scenarioSteps: game.scenarioSteps,
          questionSummary: formatted.promptZh,
          options:
            formatted.kind === 'choice'
              ? formatted.options.map((o) => ({
                  index: o.answerIndex,
                  label: o.labelZh,
                }))
              : [],
          recommendedLabel: outcome.selectedLabelZh,
          reasoning: outcome.reasoningZh,
          tier: outcome.tier,
          confidence: outcome.confidence,
          answerPayload: outcome.answerPayload,
          createdAt: new Date().toISOString(),
        };
        this.activity = 'awaiting_confirm';
        this.emitStatus();
      };

      // Shared decisions only the AI was asked (campaign step, turn order, story branch) always need the human's OK.
      if (this.mode === 'suggest' || outcome.hold === 'confirm') {
        enterSuggestMode();
        return;
      }

      if (this.mode !== 'auto') {
        this.activity = 'idle';
        this.emitStatus();
        return;
      }

      // Gentle pacing so rapid L0 bursts never flash past unreadably in active play
      const isSetupOrTransition =
        game.phase === 'CampaignPhase' ||
        formatted.category === 'campaign_continue' ||
        formatted.category === 'story_read';
      const waitMs =
        outcome.tier === 'L0'
          ? isSetupOrTransition
            ? Math.min(250, this.config.l0ActionDelayMs)
            : this.config.l0ActionDelayMs
          : this.config.actionDelayMs;
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }

      if (this.closed || this.latestGame?.scenarioSteps !== game.scenarioSteps) {
        this.activity = 'idle';
        this.emitStatus();
        return;
      }

      const modeAfterWait = this.getCurrentMode();
      if (modeAfterWait === 'suggest') {
        enterSuggestMode();
        return;
      }

      if (modeAfterWait !== 'auto') {
        this.activity = 'idle';
        this.emitStatus();
        return;
      }

      this.lastSubmittedQuestionKey = qKey;
      this.trackSubmittedDecision(
        game,
        state,
        formatted,
        outcome.answerPayload,
        outcome.selectedLabelZh,
        outcome.reasoningZh,
        outcome.tier,
      );
      this.activity = 'idle';

      // Optional brief in-character table talk for notable L2 plays
      if (outcome.chatCalloutZh) {
        this.memoryStore.appendChat(this.gameId, 'assistant', outcome.chatCalloutZh, {
          tier: outcome.tier,
          mirroredToLog: this.config.mirrorChatToGameLog,
        });
        if (this.config.mirrorChatToGameLog && state.aiInvestigatorId) {
          void this.api.sayInGameLog(this.gameId, state.aiInvestigatorId, outcome.chatCalloutZh);
        }
      }

      this.emitStatus();
      await this.sendAnswerPayload(outcome.answerPayload);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.activity = 'error';
      console.error(`[AiGameSession:${this.gameId}] processQuestion failed:`, err);
      this.emitStatus();
    } finally {
      if (this.handlingQuestionKey === qKey) {
        this.handlingQuestionKey = null;
      }
    }
  }

  private trackSubmittedDecision(
    game: RawGame,
    state: SerializedGameState,
    formatted: FormattedQuestion,
    payload: AnswerPayload,
    labelZh: string,
    reasoningZh: string,
    tier: BrainTier,
  ): void {
    const chosenOpt =
      formatted.kind === 'choice' && payload.tag === 'Answer'
        ? formatted.options.find((o) => o.answerIndex === payload.contents.choice)
        : undefined;

    if (chosenOpt?.kind === 'end_turn') {
      if (this.playerId) {
        const flushed = this.narrator.flushOnEndTurn(game, this.playerId, this.db);
        if (flushed) {
          this.publishTurnSummary(flushed, state.aiInvestigatorId);
        }
      }
      if (!this.lastActionLabel) this.lastActionLabel = labelZh;
      return;
    }

    const meaningful = isMeaningfulAction({
      rawTag: chosenOpt?.rawTag,
      optionKind: chosenOpt?.kind,
      category: formatted.category,
      labelZh,
    });

    if (meaningful) {
      const compactZh = compactActionLabel(labelZh);
      this.lastActionLabel = labelZh;
      if (this.playerId) {
        this.narrator.recordMeaningfulAction(game, this.playerId, this.db, compactZh, tier);
      }
      this.memoryStore.appendRecentAction(this.gameId, {
        round: state.roundHint,
        phase: state.phaseEn,
        phaseZh: state.phaseZh,
        scenarioSteps: game.scenarioSteps,
        tier,
        category: formatted.category,
        labelZh,
        compactZh,
        reasoningZh,
      });
    } else if (!this.lastActionLabel) {
      this.lastActionLabel = labelZh;
    }
  }

  private publishTurnSummary(
    flushed: FlushedTurnSummary,
    aiInvestigatorId: string | null,
  ): void {
    this.memoryStore.appendTurnSummary(this.gameId, flushed);
    this.memoryStore.appendChat(this.gameId, 'assistant', flushed.summaryZh, {
      tier: 'L0',
      mirroredToLog: this.config.mirrorChatToGameLog,
    });
    if (this.config.mirrorChatToGameLog && aiInvestigatorId) {
      void this.api.sayInGameLog(this.gameId, aiInvestigatorId, flushed.summaryZh);
    }
  }

  private async sendAnswerPayload(payload: AnswerPayload): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return;
    }
    // HTTP fallback if WS momentarily reconnecting
    await this.api.submitAnswerHttp(this.gameId, payload);
  }
}
