import { EventEmitter } from 'node:events';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { AppConfig } from '../config.js';
import type { DecisionRouter, BrainDecisionOutcome } from '../brain/decisionRouter.js';
import type { CardDb } from '../data/cardDb.js';
import { PRESET_DECKS, recommendPartnerDeck, type PresetDeck } from '../data/presetDecks.js';
import type { TacticalMemoryStore } from '../memory/tacticalMemory.js';
import { compactActionLabel, isMeaningfulAction, TurnNarrator } from '../memory/turnNarrator.js';
import { formatQuestion, type FormattedQuestion } from '../translator/choiceFormatter.js';
import { serializeGameState, type SerializedGameState } from '../translator/stateSerializer.js';
import type { AnswerPayload, ArkhamDBDecklist } from '../types/arkham.js';
import type { PlayMode } from '../types/ai.js';
import { blackboardFor, decideLive, type LiveOutcome } from '../brain/liveDecision.js';
import { RoundTracker } from '../translator/roundTracker.js';
import type { SharedBlackboard } from '../brain/heuristic/blackboard.js';
import { object, type LanRoomInfo } from './lanDiscovery.js';
import { LanLink } from './lanLink.js';
import { adaptLanState, lanAnswerRequest, type LanGameState } from './lanStateAdapter.js';

export function packDeck(deck: ArkhamDBDecklist): string {
  return gzipSync(JSON.stringify(deck)).toString('base64');
}

interface Member {
  id: string; name: string; host: boolean; ready: boolean; seat: number; inv: string; deck: string;
}
interface Plan { seat: number; inv: string; deck: string; ctrl: string }
interface Room { code: string; game: string; title: string; playing: boolean; seats: number; members: Member[]; plans: Plan[] }
interface Suggestion {
  id: string; key: string; outcome: BrainDecisionOutcome; formatted: FormattedQuestion;
}
type Connection = 'offline' | 'joining' | 'lobby' | 'playing' | 'reconnecting';

function readRoom(value: unknown): Room {
  if (!object(value) || typeof value.code !== 'string' || typeof value.game !== 'string' ||
      typeof value.title !== 'string' || typeof value.playing !== 'boolean' ||
      typeof value.seats !== 'number' || !Number.isInteger(value.seats) || value.seats < 1 ||
      !Array.isArray(value.members) || !Array.isArray(value.plans)) throw new Error('无效的房间快照');
  const { code, game, title, playing, seats } = value;
  const members = value.members.map((member): Member => {
    if (!object(member) || typeof member.id !== 'string' || typeof member.name !== 'string' ||
        typeof member.host !== 'boolean' || typeof member.ready !== 'boolean' ||
        typeof member.seat !== 'number' || typeof member.inv !== 'string' ||
        typeof member.deck !== 'string') throw new Error('无效的房间成员');
    const { id, name, host, ready, seat, inv, deck } = member;
    return { id, name, host, ready, seat, inv, deck };
  });
  const plans = value.plans.map((plan): Plan => {
    if (!object(plan) || typeof plan.seat !== 'number' || typeof plan.inv !== 'string' ||
        typeof plan.deck !== 'string' || typeof plan.ctrl !== 'string') throw new Error('无效的座位安排');
    const { seat, inv, deck, ctrl } = plan;
    return { seat, inv, deck, ctrl };
  });
  return { code, game, title, playing, seats, members, plans };
}

export class LanSession extends EventEmitter {
  readonly peerId = `lan-${randomBytes(6).toString('hex')}`;
  private readonly narrator = new TurnNarrator();
  private readonly blackboards = new Map<string, SharedBlackboard>();
  private readonly rounds = new RoundTracker();
  private readonly pending = new Map<number, {
    method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; acked?: boolean;
  }>();
  private nextId = 0;
  private connection: Connection = 'offline';
  private link?: LanLink;
  private endpoint?: { room: LanRoomInfo; name: string };
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private room?: Room;
  private preset?: PresetDeck;
  private deckProblem?: string;
  private gameId?: string;
  private player?: string;
  private table?: LanGameState;
  private state?: SerializedGameState;
  private mode: PlayMode = 'suggest';
  private activity = 'idle';
  private error?: string;
  private telemetry?: Pick<BrainDecisionOutcome, 'tier' | 'latencyMs' | 'usage' | 'model'>;
  private suggestion?: Suggestion;
  private answered?: string;
  private decisionEpoch = 0;
  private generation = 0;
  private deciding = false;
  private refreshing = false;
  private refreshQueued = false;
  private submitting = false;
  private chatting = false;
  private lobbyBusy = false;

  constructor(
    private readonly brain: DecisionRouter,
    private readonly db: CardDb,
    private readonly memory: TacticalMemoryStore,
    private readonly config: Pick<AppConfig, 'actionDelayMs' | 'l0ActionDelayMs'> & Partial<Pick<AppConfig, 'decisionMode'>>,
  ) { super(); }

  private get lobbyMemoryId(): string {
    const id = this.endpoint?.room.id;
    return id ? `lan-lobby-${createHash('sha256').update(id).digest('hex').slice(0, 24)}` : 'lan-lobby';
  }
  private get memoryId(): string { return this.gameId ? `lan-${this.gameId}` : this.lobbyMemoryId; }
  private get self(): Member | undefined { return this.room?.members.find((member) => member.id === this.peerId); }
  private get key(): string | undefined {
    return this.table && `${this.table.player}:${this.table.seq}:${this.table.rev}`;
  }

  snapshot() {
    const mem = this.memory.getOrCreate(this.memoryId);
    const pending = this.suggestion;
    return {
      connection: this.connection, endpoint: this.endpoint?.room, room: this.room, self: this.self,
      mode: this.mode, activity: this.activity, error: this.error, deck: this.preset?.id, deckProblem: this.deckProblem,
      gameId: this.gameId, player: this.player, phase: this.state?.phaseZh,
      round: this.table?.round, telemetry: this.telemetry, models: this.brain.modelsInfo,
      pending: pending && {
        id: pending.id, prompt: pending.formatted.promptZh,
        label: pending.outcome.selectedLabelZh, reasoning: pending.outcome.reasoningZh,
      },
      lastReasoning: mem.lastReasoning, lastTier: mem.lastTier, chat: mem.chatHistory.slice(-40),
      agreements: mem.agreements.filter((agreement) => agreement.active).slice(-12),
      actions: mem.recentActions.slice(-16), summaries: mem.turnSummaries.slice(-12),
    };
  }

  private publish(): void { this.emit('status', this.snapshot()); }

  private fail(error: unknown): void {
    this.error = error instanceof Error ? error.message : String(error);
    this.activity = 'error';
    console.warn('[LAN companion]', this.error);
    this.publish();
  }

  async joinRoom(room: LanRoomInfo, name: string): Promise<void> {
    if (this.connection !== 'offline') throw new Error('请先离开当前房间');
    if (room.playing) throw new Error('游戏已开始，只允许原有成员重连');
    this.endpoint = { room, name };
    const generation = this.generation;
    this.connection = 'joining';
    this.error = undefined;
    this.publish();
    try { await this.connect(); }
    catch (error) {
      if (this.generation === generation) {
        this.leave();
        this.fail(error);
      }
      throw error;
    }
  }

  private connect(): Promise<void> {
    const endpoint = this.endpoint;
    if (!endpoint) return Promise.reject(new Error('没有可重连的房间'));
    const { room, name } = endpoint;
    return new Promise((resolve, reject) => {
      let joined = false;
      const link = new LanLink(room.address, room.port, { id: this.peerId, name, ver: room.ver, kind: 'game' }, {
        welcome: (hostId) => {
          if (hostId !== room.id) throw new Error('主持人已改变，请重新扫描房间');
          link.send({ t: 'evt', id: 0, m: 'ping' });
        },
        message: (message) => {
          if (this.link !== link) return;
          this.receive(message);
          if (!joined && this.self) {
            joined = true;
            clearTimeout(timeout);
            this.reconnectAttempts = 0;
            resolve();
          }
        },
        close: (error) => {
          clearTimeout(timeout);
          const failure = error ?? new Error('主持人已断开连接');
          if (!joined) reject(failure);
          if (this.link !== link) return;
          this.link = undefined;
          this.rejectPending(failure);
          this.invalidate();
          if (joined || this.connection === 'reconnecting') this.scheduleReconnect(failure);
        },
      });
      const timeout = setTimeout(() => {
        link.close();
        reject(new Error('主持人没有发送房间快照'));
      }, 12_000);
      this.link = link;
    });
  }

  private scheduleReconnect(error: Error): void {
    this.connection = 'reconnecting';
    this.fail(error);
    if (++this.reconnectAttempts > 5) {
      this.leave();
      this.fail(new Error('重连失败，请重新扫描房间并加入'));
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      if (this.connection !== 'reconnecting') return;
      this.room = undefined;
      void this.connect().catch((failure: unknown) => {
        if (this.connection === 'reconnecting' && failure instanceof Error) this.fail(failure);
      });
    }, Math.min(8000, 1000 * this.reconnectAttempts));
  }

  private rejectPending(error: Error): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
  }

  private request(t: 'lan' | 'req', m: string, a: unknown): Promise<unknown> {
    const link = this.link;
    if (!link) return Promise.reject(new Error('尚未连接主持人'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      link.send({ t, id, m, a });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`主持人没有回应：${m}`));
      }, 10_000);
      this.pending.set(id, { method: t === 'lan' ? 'ack' : m, resolve, reject, timer });
    });
  }

  private receive(message: unknown): void {
    if (!object(message)) throw new Error('无效的 LAN 消息');
    const { t, m, id, a, e, code } = message;
    if (t === 'res' || (t === 'lan' && m === 'ack')) {
      if (typeof id !== 'number') throw new Error('无效的 LAN 请求编号');
      const request = this.pending.get(id);
      if (!request) return;
      if (request.method !== m) throw new Error('主持人回应与请求不匹配');
      if (m === 'ack' && !e && !code) {
        request.acked = true;
        return;
      }
      this.pending.delete(id);
      clearTimeout(request.timer);
      if (typeof e === 'string' && e) request.reject(new Error(e));
      else if (typeof code === 'string' && code) request.reject(new Error(code));
      else request.resolve(a);
    } else if (t === 'lan' && m === 'room') {
      const room = readRoom(a);
      if (!room.members.some((member) => member.id === this.peerId)) throw new Error('房间不包含 AI 队友');
      this.room = room;
      if (this.connection !== 'playing') {
        this.connection = room.playing ? 'playing' : 'lobby';
        this.activity = 'idle';
        this.error = undefined;
      }
      for (const [requestId, request] of this.pending) {
        if (!request.acked) continue;
        this.pending.delete(requestId);
        clearTimeout(request.timer);
        request.resolve(undefined);
      }
      this.publish();
    } else if (t === 'lan' && m === 'closed') {
      this.leave();
      this.fail(new Error('主持人已关闭房间'));
    } else if (t === 'evt' && m === 'ping') {
      this.link?.send({ t: 'evt', id: 0, m: 'pong' });
    } else if (t === 'evt' && (m === 'start' || m === 'owners')) {
      if (!object(a) || typeof a.game !== 'string' || !Array.isArray(a.seats)) throw new Error('无效的开局消息');
      if (this.gameId && this.gameId !== a.game && m === 'owners') return;
      const own = a.seats.find((seat: unknown) => object(seat) && seat.owner === this.peerId);
      const player = object(own) && typeof own.player === 'string' ? own.player : undefined;
      if (this.gameId !== a.game || this.player !== player) {
        this.table = undefined;
        this.state = undefined;
        this.answered = undefined;
        this.narrator.reset();
        this.invalidate();
      }
      const starting = this.gameId !== a.game;
      this.gameId = a.game;
      this.player = player;
      this.connection = 'playing';
      if (starting) this.carryLobbyAgreements();
      this.publish();
      if (this.player) this.queueRefresh();
    } else if (t === 'evt' && m === 'changed' && this.player) {
      if (!object(a) || a.seq !== this.table?.seq) this.invalidate();
      this.queueRefresh();
    } else if (t === 'evt' && m === 'end') {
      this.table = undefined;
      this.state = undefined;
      this.gameId = undefined;
      this.player = undefined;
      this.answered = undefined;
      this.invalidate();
      this.connection = 'lobby';
      this.narrator.reset();
      this.publish();
    } else if (t === 'evt' && m === 'deck-check' && object(a) && typeof a.reason === 'string') {
      this.deckProblem = a.reason || undefined;
      this.publish();
    }
  }

  private async change(change: unknown): Promise<void> { await this.request('lan', 'set', change); }

  private carryLobbyAgreements(): void {
    if (!this.gameId) return;
    const lobby = this.memory.getOrCreate(this.lobbyMemoryId);
    for (const agreement of lobby.agreements.filter((entry) => entry.active)) {
      this.memory.addAgreement(this.memoryId, agreement.summary, agreement.sourceMessage);
    }
  }

  private async lobbyAction(action: () => Promise<void>): Promise<void> {
    if (this.connection !== 'lobby' || !this.self) throw new Error('此操作仅可在准备界面进行');
    if (this.lobbyBusy) throw new Error('请等待上一项房间操作完成');
    this.lobbyBusy = true;
    try { await action(); }
    finally { this.lobbyBusy = false; }
  }

  async claimSeat(seat: number): Promise<void> {
    await this.lobbyAction(async () => {
      if (!Number.isInteger(seat) || seat < -1 || seat >= (this.room?.seats ?? 0)) throw new Error('没有这个座位');
      if (this.room?.members.some((member) => member.id !== this.peerId && member.seat === seat) && seat >= 0) {
        throw new Error('这个座位已经有人');
      }
      if (seat >= 0 && !this.preset) throw new Error('请先选择牌组');
      await this.change({ ready: false, seat, inv: seat >= 0 ? this.preset?.investigatorCode : '', deck: seat >= 0 ? this.preset?.decklist.name : '' });
    });
  }

  async setDeck(id: string): Promise<void> {
    await this.lobbyAction(async () => {
      const codes = (this.room?.members ?? []).filter((member) => member.id !== this.peerId).map((member) => member.inv);
      codes.push(...(this.room?.plans ?? []).filter((plan) => plan.seat !== this.self?.seat).map((plan) => plan.inv));
      const preset = id === 'auto' ? recommendPartnerDeck(codes, { cardDb: this.db }) : PRESET_DECKS.find((deck) => deck.id === id);
      if (!preset) throw new Error('没有这个预设牌组');
      if (codes.some((code) => code.replace(/^c/, '') === preset.investigatorCode)) {
        throw new Error('该调查员已被选择，请换一位');
      }
      const seat = this.self?.seat ?? -1;
      this.deckProblem = undefined;
      await this.change({
        ready: false, deckData: packDeck(preset.decklist),
        ...(seat >= 0 ? { seat, inv: preset.investigatorCode, deck: preset.decklist.name } : {}),
      });
      this.preset = preset;
      this.publish();
    });
  }

  async setReady(ready: boolean): Promise<void> {
    await this.lobbyAction(async () => {
      if (ready && (!this.preset || (this.self?.seat ?? -1) < 0)) throw new Error('请先选择牌组并入座');
      if (ready && this.deckProblem) throw new Error(this.deckProblem);
      await this.change({ ready });
    });
  }

  setMode(mode: PlayMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.invalidate();
    this.activity = 'idle';
    this.error = undefined;
    this.publish();
    this.maybeDecide();
  }

  resync(): void {
    if (!this.player || this.connection !== 'playing') throw new Error('当前没有可同步的牌局座位');
    this.invalidate();
    this.error = undefined;
    this.activity = 'idle';
    this.publish();
    this.queueRefresh();
  }

  private invalidate(): void {
    this.decisionEpoch++;
    this.suggestion = undefined;
    if (this.activity !== 'error') this.activity = 'idle';
  }

  private queueRefresh(): void {
    this.refreshQueued = true;
    if (!this.refreshing && !this.submitting) void this.refresh();
  }

  private async refresh(): Promise<void> {
    this.refreshing = true;
    try {
      while (this.refreshQueued && this.player && this.link && this.connection === 'playing') {
        this.refreshQueued = false;
        const { player, link } = this;
        const result = await this.request('req', 'open', { player, follow: false, withSide: true });
        if (this.link === link && this.player === player) this.acceptTable(result);
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.refreshing = false;
      this.maybeDecide();
    }
  }

  private acceptTable(result: unknown): void {
    const table = adaptLanState(result);
    if (table.game.id !== this.gameId || table.player !== this.player) {
      throw new Error('主持人状态与 AI 座位不符，已停止提交');
    }
    const previousKey = this.key;
    this.table = table;
    if (this.key !== previousKey) {
      this.invalidate();
      if (this.answered !== this.key) this.answered = undefined;
    }
    const observed = this.rounds.observe(table.game);
    this.state = serializeGameState(table.game, table.player, this.db, this.preset?.decklist, table.round > 0 ? table.round : observed);
    const flushed = this.narrator.observeGame(table.game, table.player, this.db);
    if (flushed) this.memory.appendTurnSummary(this.memoryId, flushed);
    this.publish();
  }

  private maybeDecide(): void {
    const { table, key, state } = this;
    if (!table || !key || !state || this.connection !== 'playing' || this.mode === 'paused' ||
        this.deciding || this.submitting || this.refreshing || this.activity === 'error' ||
        this.suggestion || this.answered === key) return;
    const question = table.game.question[table.player];
    if (!question) return;
    const epoch = this.decisionEpoch;
    this.deciding = true;
    void (async () => {
      const formatted = formatQuestion(question, table.game, table.player, this.db);
      if (formatted.kind === 'unsupported') {
        this.mode = 'paused';
        this.activity = 'paused_unsupported';
        this.error = formatted.reasonZh;
        this.publish();
        return;
      }
      if (formatted.kind === 'deck' && table.hostChoosesDeck) return;
      const live: LiveOutcome = formatted.kind === 'deck'
        ? {
          tier: 'L0', answerPayload: formatted.buildAnswer(
            (this.preset ?? recommendPartnerDeck(formatted.usedInvestigators, { cardDb: this.db })).decklist,
          ),
          selectedLabelZh: this.preset?.investigatorNameZh ?? '匹配互补调查员',
          reasoningZh: '使用已选预设牌组，或按其他调查员自动匹配。',
          latencyMs: 0, usage: null, model: null, confidence: null, escalationReason: null,
        }
        : await decideLive({
          mode: this.config.decisionMode ?? 'full', router: this.brain, memoryId: this.memoryId, game: table.game, playerId: table.player,
          db: this.db, state, question: formatted, autoSubmitted: this.mode === 'auto', blackboard: blackboardFor(this.blackboards, table.game.id),
          partnerKind: 'human',
          hooks: {
            onActivityChange: (activity) => {
              if (epoch !== this.decisionEpoch) return;
              this.activity = activity;
              this.publish();
            },
          },
        });
      if (epoch !== this.decisionEpoch || key !== this.key) return;
      // Shared prompts the human also sees are theirs to trigger; never answer them for the table.
      if (live.hold === 'wait') {
        this.activity = 'awaiting_human';
        this.publish();
        return;
      }
      const outcome: BrainDecisionOutcome = live;
      this.telemetry = { tier: outcome.tier, latencyMs: outcome.latencyMs, usage: outcome.usage, model: outcome.model };
      this.memory.recordDecisionReasoning(this.memoryId, outcome.reasoningZh, outcome.tier);
      const suggestion = { id: randomUUID(), key, formatted, outcome };
      // Shared decisions only the AI was asked (campaign step, turn order, story branch) always need the human's OK.
      if (this.mode === 'suggest' || live.hold === 'confirm') {
        this.suggestion = suggestion;
        this.activity = 'awaiting_confirm';
        this.publish();
      } else if (this.mode === 'auto') {
        this.publish();
        const delay = outcome.tier === 'L0' ? this.config.l0ActionDelayMs : this.config.actionDelayMs;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        if (epoch === this.decisionEpoch && key === this.key && this.mode === 'auto') {
          await this.submit(suggestion, true);
        }
      }
    })().catch((error: unknown) => {
      if (epoch === this.decisionEpoch && this.activity !== 'error') this.fail(error);
    }).finally(() => {
      this.deciding = false;
      if (epoch !== this.decisionEpoch) this.maybeDecide();
    });
  }

  async confirmSuggestion(id: string): Promise<void> {
    if (this.suggestion?.id !== id || this.mode === 'paused') throw new Error('建议已失效，请等待最新建议');
    await this.submit(this.suggestion, false);
  }

  private async submit(suggestion: Suggestion, auto: boolean): Promise<void> {
    const { table, state, link } = this;
    if (!table || !state || !link || this.submitting || this.refreshing || suggestion.key !== this.key) {
      throw new Error('牌局已有变化，请等待最新建议');
    }
    this.submitting = true;
    this.suggestion = undefined;
    this.activity = 'idle';
    const { outcome, formatted } = suggestion;
    const request = lanAnswerRequest(table, outcome.answerPayload, auto);
    try {
      const result = await this.request('req', request.method, request.args);
      if (this.link !== link || this.player !== table.player || this.gameId !== table.game.id) return;
      this.answered = suggestion.key;
      this.recordAction(table, state, formatted, outcome.answerPayload, outcome);
      this.acceptTable(result);
    } catch (error) {
      if (this.link === link) {
        this.answered = suggestion.key; // Re-read after rejection; never blindly retry a mutation.
        this.queueRefresh();
        this.fail(error);
      }
      throw error;
    } finally {
      this.submitting = false;
      if (this.refreshQueued) this.queueRefresh();
      else this.maybeDecide();
    }
  }

  private recordAction(table: LanGameState, state: SerializedGameState, formatted: FormattedQuestion, payload: AnswerPayload, outcome: BrainDecisionOutcome): void {
    const option = formatted.kind === 'choice' && payload.tag === 'Answer'
      ? formatted.options.find((item) => item.answerIndex === payload.contents.choice)
      : undefined;
    if (option?.kind === 'end_turn') {
      const flushed = this.narrator.flushOnEndTurn(table.game, table.player, this.db);
      if (flushed) this.memory.appendTurnSummary(this.memoryId, flushed);
      return;
    }
    const labelZh = outcome.selectedLabelZh;
    if (isMeaningfulAction({ rawTag: option?.rawTag, optionKind: option?.kind, category: formatted.category, labelZh })) {
      const compactZh = compactActionLabel(labelZh);
      this.narrator.recordMeaningfulAction(table.game, table.player, this.db, compactZh, outcome.tier);
      this.memory.appendRecentAction(this.memoryId, {
        round: table.round, phase: state.phaseEn, phaseZh: state.phaseZh, scenarioSteps: table.game.scenarioSteps,
        tier: outcome.tier, category: formatted.category, labelZh, compactZh, reasoningZh: outcome.reasoningZh,
      });
    }
  }

  async chat(message: string): Promise<void> {
    if (this.chatting) throw new Error('AI 正在回复上一条消息');
    this.chatting = true;
    const generation = this.generation;
    const memoryId = this.memoryId;
    try {
      const pending = this.brain.handleUserChat(memoryId, message, this.state ?? null);
      this.publish();
      const reply = await pending;
      if (this.generation === generation) {
        if (memoryId === this.lobbyMemoryId) this.carryLobbyAgreements();
        this.telemetry = { tier: 'L2', latencyMs: reply.latencyMs, usage: reply.usage, model: this.brain.modelsInfo.system2Model };
        this.publish();
      }
    } finally { this.chatting = false; }
  }

  leave(): void {
    clearTimeout(this.reconnectTimer);
    const link = this.link;
    this.link = undefined;
    if (link) {
      try { link.send({ t: 'lan', id: 0, m: 'leave' }); link.close(true); }
      catch { link.close(); }
    }
    this.rejectPending(new Error('已离开房间'));
    this.generation++;
    this.invalidate();
    this.connection = 'offline';
    this.activity = 'idle';
    this.error = undefined;
    this.room = undefined;
    this.endpoint = undefined;
    this.preset = undefined;
    this.deckProblem = undefined;
    this.gameId = undefined;
    this.player = undefined;
    this.table = undefined;
    this.state = undefined;
    this.telemetry = undefined;
    this.answered = undefined;
    this.refreshQueued = false;
    this.reconnectAttempts = 0;
    this.narrator.reset();
    this.publish();
  }
}
