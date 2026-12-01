import type { ServerResponse } from 'node:http';
import type { AppConfig } from '../config.js';
import type { DecisionLogEntry, PlayMode, SessionStatusSnapshot } from '../types/ai.js';
import { CardDb } from '../data/cardDb.js';
import { DecisionRouter } from '../brain/decisionRouter.js';
import { TacticalMemoryStore } from '../memory/tacticalMemory.js';
import { DecisionLogger } from '../memory/decisionLogger.js';
import { ArkhamApiClient } from './arkhamApi.js';
import { AiGameSession } from './gameSession.js';

export class SessionManager {
  private sessions = new Map<string, AiGameSession>();
  private sseClients = new Map<string, Set<ServerResponse>>();

  constructor(
    private readonly config: AppConfig,
    private readonly api: ArkhamApiClient,
    private readonly db: CardDb,
    private readonly router: DecisionRouter,
    private readonly memoryStore: TacticalMemoryStore,
    private readonly decisionLogger: DecisionLogger,
  ) {}

  async joinGame(
    gameId: string,
    opts?: { presetDeckId?: string; mode?: PlayMode },
  ): Promise<SessionStatusSnapshot> {
    let session = this.sessions.get(gameId);
    if (session) {
      if (opts?.presetDeckId) session.setPresetDeck(opts.presetDeckId);
      if (opts?.mode) session.setMode(opts.mode);
      if (!session.getStatus().connected) {
        return session.start();
      }
      return session.resync();
    }

    session = new AiGameSession(
      gameId,
      this.config,
      this.api,
      this.db,
      this.router,
      this.memoryStore,
      this.decisionLogger,
      (snapshot) => this.broadcast(gameId, snapshot),
      opts,
    );
    this.sessions.set(gameId, session);
    try {
      return await session.start();
    } catch (err) {
      session.stop();
      this.sessions.delete(gameId);
      throw err;
    }
  }

  getStatus(gameId: string): SessionStatusSnapshot {
    const existing = this.sessions.get(gameId);
    if (existing) return existing.getStatus();

    const mem = this.memoryStore.getOrCreate(gameId);
    return {
      gameId,
      connected: false,
      joined: false,
      playerId: null,
      investigatorId: null,
      investigatorName: mem.aiInvestigatorName || null,
      presetDeckId: 'auto',
      mode: 'auto',
      activity: 'idle',
      lastReasoning: mem.lastReasoning,
      lastTier: mem.lastTier,
      lastActionLabel: null,
      lastError: null,
      unsupportedNotice: null,
      pendingSuggestion: null,
      scenarioSteps: 0,
      phase: null,
      gameState: null,
      tacticalMemory: {
        scenarioGoal: mem.scenarioGoal,
        deckPlaybook: mem.deckPlaybook,
        activeTurnPlan: mem.activeTurnPlan,
        agreements: mem.agreements.filter((a) => a.active),
      },
      recentActions: mem.recentActions.slice(-25),
      turnSummaries: mem.turnSummaries.slice(-12),
      chatHistory: mem.chatHistory.slice(-30),
      stats: this.decisionLogger.getStats(gameId),
      models: this.router.modelsInfo,
    };
  }

  setMode(gameId: string, mode: PlayMode): SessionStatusSnapshot {
    const session = this.sessions.get(gameId);
    if (!session) throw new Error('AI 队友尚未加入此对局');
    return session.setMode(mode);
  }

  async confirmSuggestion(gameId: string, choiceIndex?: number): Promise<SessionStatusSnapshot> {
    const session = this.sessions.get(gameId);
    if (!session) throw new Error('AI 队友尚未加入此对局');
    return session.confirmSuggestion(choiceIndex);
  }

  async resync(gameId: string): Promise<SessionStatusSnapshot> {
    const session = this.sessions.get(gameId);
    if (!session) throw new Error('AI 队友尚未加入此对局');
    return session.resync();
  }

  async chat(
    gameId: string,
    message: string,
    mirrorToLog?: boolean,
  ): Promise<{ replyZh: string; agreementAdded: string | null; status: SessionStatusSnapshot }> {
    const session = this.sessions.get(gameId);
    if (session) {
      return session.chat(message, mirrorToLog);
    }
    // Allow tactical chat even before joining (no live board state yet)
    const res = await this.router.handleUserChat(gameId, message, null);
    const status = this.getStatus(gameId);
    this.broadcast(gameId, status);
    return {
      replyZh: res.replyZh,
      agreementAdded: res.agreementAdded,
      status,
    };
  }

  leaveGame(gameId: string): void {
    const session = this.sessions.get(gameId);
    if (session) {
      session.stop();
      this.sessions.delete(gameId);
    }
    this.broadcast(gameId, this.getStatus(gameId));
  }

  getLogs(gameId: string): { entries: DecisionLogEntry[]; stats: ReturnType<DecisionLogger['getStats']> } {
    return {
      entries: this.decisionLogger.getEntries(gameId),
      stats: this.decisionLogger.getStats(gameId),
    };
  }

  addSseClient(gameId: string, res: ServerResponse): void {
    let set = this.sseClients.get(gameId);
    if (!set) {
      set = new Set();
      this.sseClients.set(gameId, set);
    }
    set.add(res);
    // Push initial snapshot immediately
    res.write(`event: status\ndata: ${JSON.stringify(this.getStatus(gameId))}\n\n`);

    res.on('close', () => {
      set?.delete(res);
      if (set && set.size === 0) this.sseClients.delete(gameId);
    });
  }

  private broadcast(gameId: string, snapshot: SessionStatusSnapshot): void {
    const set = this.sseClients.get(gameId);
    if (!set || set.size === 0) return;
    const payload = `event: status\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of set) {
      try {
        res.write(payload);
      } catch {
        set.delete(res);
      }
    }
  }

  shutdownAll(): void {
    for (const s of this.sessions.values()) s.stop();
    this.sessions.clear();
    for (const set of this.sseClients.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
    this.sseClients.clear();
  }
}
