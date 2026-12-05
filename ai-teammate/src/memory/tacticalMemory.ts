import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  BrainTier,
  ChatMessage,
  RecordedAction,
  TacticalAgreement,
  TacticalMemory,
  TurnSummaryEntry,
} from '../types/ai.js';

export class TacticalMemoryStore {
  private readonly dir: string;
  private cache = new Map<string, TacticalMemory>();
  private boardVersions = new Map<string, string>();
  private planningRounds = new Set<string>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'memory');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private filePath(gameId: string): string {
    const safe = gameId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safe}.json`);
  }

  getOrCreate(gameId: string): TacticalMemory {
    const cached = this.cache.get(gameId);
    if (cached) return cached;

    const fp = this.filePath(gameId);
    if (fs.existsSync(fp)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(fp, 'utf8')) as TacticalMemory;
        if (!Array.isArray(loaded.recentActions)) loaded.recentActions = [];
        if (!Array.isArray(loaded.turnSummaries)) loaded.turnSummaries = [];
        this.cache.set(gameId, loaded);
        return loaded;
      } catch {
        // Corrupt file falls back to fresh memory
      }
    }

    const fresh: TacticalMemory = {
      gameId,
      scenarioName: '',
      aiInvestigatorCode: '',
      aiInvestigatorName: '',
      partnerInvestigatorCode: '',
      partnerInvestigatorName: '',
      scenarioGoal: '',
      deckPlaybook: '',
      activeTurnPlan: '',
      activeTurnPlanRound: 0,
      agreements: [],
      chatHistory: [],
      recentActions: [],
      turnSummaries: [],
      lastReasoning: '',
      lastTier: null,
      updatedAt: new Date().toISOString(),
    };
    this.cache.set(gameId, fresh);
    this.save(fresh);
    return fresh;
  }

  save(memory: TacticalMemory): void {
    memory.updatedAt = new Date().toISOString();
    this.cache.set(memory.gameId, memory);
    const fp = this.filePath(memory.gameId);
    const tmp = `${fp}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(memory, null, 2), 'utf8');
    replaceFile(tmp, fp);
  }

  updateIdentity(
    gameId: string,
    patch: Partial<
      Pick<
        TacticalMemory,
        | 'scenarioName'
        | 'aiInvestigatorCode'
        | 'aiInvestigatorName'
        | 'partnerInvestigatorCode'
        | 'partnerInvestigatorName'
        | 'scenarioGoal'
      >
    >,
  ): TacticalMemory {
    const mem = this.getOrCreate(gameId);
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (v && (mem as unknown as Record<string, unknown>)[k] !== v) {
        (mem as unknown as Record<string, unknown>)[k] = v;
        changed = true;
      }
    }
    if (changed) this.save(mem);
    return mem;
  }

  setDeckPlaybook(gameId: string, playbook: string, scenarioGoal?: string): TacticalMemory {
    const mem = this.getOrCreate(gameId);
    if (!isEnglishOnly(playbook)) return mem;
    mem.deckPlaybook = playbook.trim();
    if (scenarioGoal && scenarioGoal.trim() && isEnglishOnly(scenarioGoal)) {
      mem.scenarioGoal = scenarioGoal.trim();
    }

    this.save(mem);
    return mem;
  }

  setPilotingGuide(gameId: string, guide: string): void {
    const mem = this.getOrCreate(gameId);
    if (mem.pilotingGuideEn === guide) return;
    mem.pilotingGuideEn = guide;
    this.save(mem);
  }

  setActiveTurnPlan(gameId: string, plan: string, round: number, boardKey?: string): TacticalMemory {
    const mem = this.getOrCreate(gameId);
    if (!isEnglishOnly(plan)) return mem;
    mem.activeTurnPlan = plan.trim();
    mem.activeTurnPlanRound = round;
    mem.activeTurnPlanBoardKey = boardKey;
    this.save(mem);
    return mem;
  }

  recordDecisionReasoning(gameId: string, reasoning: string, tier: BrainTier): TacticalMemory {
    const mem = this.getOrCreate(gameId);
    mem.lastReasoning = reasoning.trim();
    mem.lastTier = tier;
    this.save(mem);
    return mem;
  }

  addAgreement(gameId: string, summary: string, sourceMessage: string): TacticalAgreement {
    const mem = this.getOrCreate(gameId);
    const trimmed = isEnglishOnly(summary) ? rigidDirective(summary) : summary.trim();
    // Deduplicate identical active agreements
    const existing = mem.agreements.find((a) => a.active && a.summary === trimmed);
    if (existing) return existing;

    const agreement: TacticalAgreement = {
      id: crypto.randomUUID(),
      summary: trimmed,
      sourceMessage: sourceMessage.trim(),
      createdAt: new Date().toISOString(),
      active: true,
    };
    mem.agreements.push(agreement);
    // Keep last 8 active agreements to stay crisp and relevant
    const active = mem.agreements.filter((a) => a.active);
    if (active.length > 8) {
      active[0].active = false;
    }
    this.save(mem);
    return agreement;
  }

  /** Deactivates the listed active agreements (1-based positions as shown by activeAgreements). */
  supersedeAgreements(gameId: string, positions: number[]): string[] {
    const mem = this.getOrCreate(gameId);
    const active = mem.agreements.filter((a) => a.active);
    const dropped = positions.flatMap((p) => active[p - 1] ? [active[p - 1]] : []);
    for (const a of dropped) a.active = false;
    if (dropped.length) this.save(mem);
    return dropped.map((a) => a.summary);
  }

  /** Live human orders for decision prompts: English only, oldest first. */
  humanDirectives(gameId: string): string[] {
    return this.getOrCreate(gameId).agreements.filter((a) => a.active && isEnglishOnly(a.summary)).map((a) => a.summary);
  }

  clearAgreements(gameId: string): void {
    const mem = this.getOrCreate(gameId);
    for (const a of mem.agreements) a.active = false;
    this.save(mem);
  }

  appendChat(
    gameId: string,
    role: ChatMessage['role'],
    content: string,
    extras: Partial<Pick<ChatMessage, 'mirroredToLog' | 'tier' | 'fromAiPartner'>> = {},
  ): ChatMessage {
    const mem = this.getOrCreate(gameId);
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      role,
      content: content.trim(),
      timestamp: new Date().toISOString(),
      ...extras,
    };
    mem.chatHistory.push(msg);
    if (mem.chatHistory.length > 60) {
      mem.chatHistory = mem.chatHistory.slice(-60);
    }
    this.save(mem);
    return msg;
  }

  appendRecentAction(gameId: string, action: Omit<RecordedAction, 'id' | 'timestamp'>): RecordedAction {
    const mem = this.getOrCreate(gameId);
    const entry: RecordedAction = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...action,
    };
    mem.recentActions.push(entry);
    if (mem.recentActions.length > 40) {
      mem.recentActions = mem.recentActions.slice(-40);
    }
    this.save(mem);
    return entry;
  }

  appendTurnSummary(
    gameId: string,
    summary: Omit<TurnSummaryEntry, 'id' | 'timestamp'>,
  ): TurnSummaryEntry {
    const mem = this.getOrCreate(gameId);
    const entry: TurnSummaryEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...summary,
    };
    mem.turnSummaries.push(entry);
    if (mem.turnSummaries.length > 20) {
      mem.turnSummaries = mem.turnSummaries.slice(-20);
    }
    this.save(mem);
    return entry;
  }

  markOpeningPlaybookAttempted(gameId: string) {
    const mem = this.getOrCreate(gameId);
    mem.openingPlaybookAttempted = true;
    this.save(mem);
  }

  setRoundAssessment(gameId: string, assessment: NonNullable<TacticalMemory['roundAssessment']>) {
    const mem = this.getOrCreate(gameId);
    mem.roundAssessment = assessment;
    this.save(mem);
  }

  observeBoard(gameId: string, version: string) {
    this.boardVersions.set(gameId, version);
  }

  isCurrentBoard(gameId: string, version: string) {
    return this.boardVersions.get(gameId) === version;
  }

  startRoundFlight(gameId: string) {
    if (this.planningRounds.has(gameId)) return false;
    this.planningRounds.add(gameId);
    return true;
  }

  finishRoundFlight(gameId: string) {
    this.planningRounds.delete(gameId);
  }

  formatRoundPriority(gameId: string, key: string | undefined): string {
    if (!key) return '';
    const assessment = this.getOrCreate(gameId).roundAssessment;
    const plan = assessment?.key === key ? assessment.priority : undefined;
    return plan ? `Shared round claims (provisional; current observed facts override): ${plan.situationBrief}\n` +
      plan.priorities.map((goal, i) => `P${i + 1}: ${goal}`).join('\n') + `\nResign policy: ${plan.resignPolicy}` : '';
  }

  /**
   * Decision prompts (default) carry only English lines; human Chinese chat is already distilled into English agreements.
   * The human-facing chat prompt passes includeChineseChat to see the raw conversation.
   */
  formatForPrompt(gameId: string, compact = false, round?: number, partnerCanAct = true, boardKey?: string, includeChineseChat = false): string {
    const mem = this.getOrCreate(gameId);
    const activeAgreements = mem.agreements.filter((a) => a.active);
    const parts: string[] = [];

    if (mem.scenarioGoal) parts.push(`Scenario goal: ${mem.scenarioGoal}`);
    if (mem.deckPlaybook) {
      parts.push(
        compact
          ? `Team roles: ${mem.deckPlaybook.slice(0, 240)}`
          : `## Opening team playbook\n${mem.deckPlaybook}`,
      );
    }
    if (mem.pilotingGuideEn) {
      parts.push(compact
        ? `Preset piloting: ${mem.pilotingGuideEn.split('\n').slice(0, 3).join(' ').slice(0, 480)}`
        : `## Preset piloting guide (apply only to cards and options actually available)\n${mem.pilotingGuideEn}`);
    }
    if (mem.activeTurnPlan && (round === undefined || mem.activeTurnPlanRound === round) &&
        (!mem.activeTurnPlanBoardKey || boardKey === mem.activeTurnPlanBoardKey)) {
      parts.push(`## Provisional turn plan (follow only while the current board still allows it)\n${mem.activeTurnPlan}`);
    }
    // Decision prompts render human orders in a dedicated block next to the legal options; chat sees them here.
    if (includeChineseChat && activeAgreements.length > 0) {
      parts.push(`## Active agreements with the human teammate (numbered)\n${activeAgreements.map((a, i) => `[${i + 1}] ${a.summary}`).join('\n')}`);
    }
    const availableChat = (partnerCanAct ? mem.chatHistory : mem.chatHistory.filter((message) => !message.fromAiPartner))
      .filter((message) => includeChineseChat || isEnglishOnly(message.content));
    if (!compact && availableChat.length > 0) {
      const recentChat = availableChat
        .slice(-6)
        .map((m) => `${m.role === 'user' ? (m.fromAiPartner ? 'AI partner' : 'Human teammate') : m.role === 'assistant' ? 'Me (AI)' : 'System'}: ${m.content}`)
        .join('\n');
      parts.push(`## Recent chat (human lines may be Chinese; reason in English)\n${recentChat}`);
    }
    if (compact) {
      const partnerUpdates = availableChat.filter((message) => message.fromAiPartner).slice(-2);
      if (partnerUpdates.length) {
        parts.push(`## AI partner updates\n${partnerUpdates.map((message) => message.content.slice(0, 180)).join('\n')}`);
      }
    }

    return parts.join('\n');
  }
}

/** Decision-chain memory (goal, playbook, plans) is English-only; CJK text belongs to human chat. */
export function isEnglishOnly(text: string) {
  return !/[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(text);
}
import { replaceFile } from '../data/replaceFile.js';
import { rigidDirective } from '../brain/directives.js';
