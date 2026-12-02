import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import WebSocket from 'ws';
import { loadConfig } from './config.js';
import { ArkhamApiClient } from './connector/arkhamApi.js';
import { CardDb, normalizeCardCode } from './data/cardDb.js';
import { PRESET_DECKS, planUpgrade } from './data/presetDecks.js';
import { DecisionRouter, type BrainDecisionOutcome } from './brain/decisionRouter.js';
import { SystemOneClient } from './brain/systemOneClient.js';
import { createSystem2Client } from './brain/systemTwoClient.js';
import { DecisionLogger } from './memory/decisionLogger.js';
import { TacticalMemoryStore } from './memory/tacticalMemory.js';
import { TurnNarrator, isMeaningfulAction } from './memory/turnNarrator.js';
import { formatQuestion } from './translator/choiceFormatter.js';
import { serializeGameState } from './translator/stateSerializer.js';
import type { TokenUsage } from './types/ai.js';
import type { ArkhamDBDecklist, RawGame, RawQuestion } from './types/arkham.js';

export { planUpgrade } from './data/presetDecks.js';

const exec = promisify(execFile);
const campaignScenarios = ['01104', '01120', '01142'];
const accountPrefix = 'arkham_dual_ai';
export const DUAL_AI_PRESET_IDS = ['zoey-guardian', 'daisy-seeker'] as const;

type CampaignUpgradeSeat = { playerId: string; deck: ArkhamDBDecklist; xpSpent: number };
type CampaignInvestigator = RawGame['investigators'][string];

export function planCampaignUpgrade(
  seat: Pick<CampaignUpgradeSeat, 'deck' | 'xpSpent'>,
  investigator: Pick<CampaignInvestigator, 'xp' | 'spentXp'>,
) {
  // UpdateDeck marks all earned XP as spent in the engine, irrespective of purchases.
  const availableXp = Math.max(0, (investigator.xp ?? 0) - seat.xpSpent);
  return { ...planUpgrade(seat.deck, availableXp), availableXp };
}

export function hasCampaignUpgrade(seats: readonly CampaignUpgradeSeat[], investigators: readonly CampaignInvestigator[]) {
  return seats.some((seat) => {
    const investigator = investigators.find((i) => i.playerId === seat.playerId);
    return investigator && !investigator.eliminated && planCampaignUpgrade(seat, investigator).spent > 0;
  });
}

export function questionGuard(limit = 5) {
  const visits = new Map<string, number>();
  return (key: string) => {
    const count = (visits.get(key) ?? 0) + 1;
    visits.set(key, count);
    if (count > limit) throw new Error('Loop guard: same board and question seen more than five times');
  };
}

function unlabel(question: RawQuestion): RawQuestion {
  while (question.question && ['QuestionLabel', 'QuestionWithSource', 'PayCostQuestion'].includes(question.tag)) {
    question = question.question;
  }
  return question;
}

function latency(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return {
    count: sorted.length,
    avg: sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : null,
    p50: percentile(0.5), p95: percentile(0.95),
  };
}

type ModelCall = {
  seat: number; scenario: string; tier: 'L1' | 'L2'; ms: number;
  usage: TokenUsage | null; model?: string; error?: string; finishReason?: string; completionAttempts?: number; timedOutAttempts?: number;
};

export function modelBill(calls: ModelCall[], provider = 'azure-foundry') {
  return Object.fromEntries((['L1', 'L2'] as const).map((tier) => {
    const rows = calls.filter((c) => c.tier === tier);
    const usage = rows.flatMap((c) => c.usage ? [c.usage] : []);
    const input = usage.reduce((sum, u) => sum + u.inputTokens, 0);
    const output = usage.reduce((sum, u) => sum + u.outputTokens, 0);
    const cached = usage.reduce((sum, u) => sum + (u.cachedInputTokens ?? 0), 0);
    const usd = tier === 'L1' ? input * 0.042 / 1e6
      : provider === 'azure-foundry' ? (input - cached + cached * 0.05 + output * 5) / 1e6 : null;
    return [tier, {
      ...latency(rows.map((c) => c.ms)), input, output, cached, usd, aud: usd === null ? null : usd * 1.42,
      models: [...new Set(rows.flatMap((c) => c.model ? [c.model] : []))],
      retriedCompletions: rows.filter((c) => (c.completionAttempts ?? 1) > 1).length,
      timedOutAttempts: rows.reduce((total, c) => total + (c.timedOutAttempts ?? 0), 0),
      missingUsage: rows.length - usage.length, failures: rows.filter((c) => c.error).length,
      cachedReported: usage.filter((u) => u.cachedInputTokens !== undefined).length,
    }];
  }));
}

type Decision = {
  seat: number; scenario: string; step: number; tier: BrainDecisionOutcome['tier']; ms: number;
  reason: string | null; phase: string; prompt: string; label: string; reasoning: string;
};

function decisionStats(rows: Decision[]) {
  const count = rows.length;
  const reasons: Record<string, number> = {};
  const exactReasons: Record<string, number> = {};
  for (const row of rows) {
    if (!row.reason) continue;
    const key = row.reason.split('(')[0];
    reasons[key] = (reasons[key] ?? 0) + 1;
    exactReasons[row.reason] = (exactReasons[row.reason] ?? 0) + 1;
  }
  return {
    count, reasons, exactReasons,
    tiers: Object.fromEntries((['L0', 'L1', 'L2'] as const).map((tier) => {
      const subset = rows.filter((row) => row.tier === tier);
      return [tier, { ...latency(subset.map((row) => row.ms)), percent: count ? subset.length * 100 / count : 0 }];
    })),
  };
}

function currentScenario(game: RawGame) {
  return normalizeCardCode((game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That)?.id);
}

function snapshot(game: RawGame, fallbackRounds: number, seats: readonly CampaignUpgradeSeat[]) {
  const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
  return {
    state: game.gameState.tag, outcome: game.outcome, rounds: game.roundCount ?? fallbackRounds,
    roundSource: game.roundCount === undefined ? 'observed phase transitions' : 'engine',
    steps: game.scenarioSteps, resolutions: campaign?.resolutions, campaignLog: campaign?.log,
    questions: Object.values(game.question).map((q) => unlabel(q).tag),
    investigators: Object.values(game.investigators).map((i) => ({
      code: i.cardCode, xp: i.xp, spentXp: seats.find((s) => s.playerId === i.playerId)?.xpSpent,
      engineSpentXp: i.spentXp,
      physicalTrauma: i.physicalTrauma, mentalTrauma: i.mentalTrauma,
    })),
  };
}

function integerFlag(name: string, value: string, max: number) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(`--${name} must be 1..${max}`);
  return n;
}

async function main() {
  const { values } = parseArgs({ options: {
    difficulty: { type: 'string', default: 'Standard' },
    'max-seconds': { type: 'string', default: '1800' },
    'max-steps': { type: 'string', default: '1200' },
    'output-dir': { type: 'string' },
    'seat-1': { type: 'string', default: DUAL_AI_PRESET_IDS[0] },
    'seat-2': { type: 'string', default: DUAL_AI_PRESET_IDS[1] },
    'docker-stats': { type: 'boolean', default: false },
  } });
  const difficulty = values.difficulty;
  const presets = [values['seat-1'], values['seat-2']].map((id) => {
    const preset = PRESET_DECKS.find((entry) => entry.id === id);
    if (!preset) throw new Error(`Unknown preset ID: ${id}`);
    return preset;
  });
  if (presets[0].investigatorCode === presets[1].investigatorCode) throw new Error('Dual-AI seats require different investigators');
  if (difficulty !== 'Standard' && difficulty !== 'Hard') throw new Error('--difficulty must be Standard or Hard');
  const seconds = integerFlag('max-seconds', values['max-seconds'], 3600);
  const maxSteps = integerFlag('max-steps', values['max-steps'], 2000);
  const cfg = loadConfig();
  const backend = process.env.ARKHAM_BACKEND_URL || 'http://localhost:3080';
  const base = new URL(backend);
  if (!['http:', 'https:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.port === '3110') {
    throw new Error('Dual-AI runner requires a loopback Arkham web backend distinct from port 3110');
  }
  if (!['azure-foundry', 'deepseek'].includes(cfg.system2.provider)) throw new Error('Dual-AI runner supports Azure Foundry and DeepSeek System 2');
  const started = performance.now();
  const deadline = AbortSignal.timeout(seconds * 1000);
  const id = randomBytes(6).toString('hex');
  const dir = path.join(path.resolve(values['output-dir'] ?? cfg.dataDir), `dual-ai-${id}`);
  mkdirSync(dir, { recursive: true });
  const log = (type: string, detail: object) => {
    appendFileSync(path.join(dir, 'events.jsonl'), `${JSON.stringify({ type, timestamp: new Date().toISOString(), ...detail })}\n`);
  };
  const db = new CardDb({
    cardsEnPath: cfg.cardsEnPath, cardsZhPath: cfg.cardsZhPath,
    localesEnDir: cfg.localesEnDir, localesZhDir: cfg.localesZhDir,
  });
  const calls: ModelCall[] = [];
  const decisions: Decision[] = [];
  let spectatorSocket: WebSocket | undefined;
  let gameId: string | undefined;
  let scenario = campaignScenarios[0];
  const scenarios: Record<string, ReturnType<typeof snapshot>> = {};
  const upgradesRequested = new Set<string>();
  const elapsed: Record<string, number> = {};
  let scenarioStarted = started;
  let submitted = 0;
  let rounds = 0;
  let phase: string | undefined;
  let lastGame: RawGame | undefined;
  let lastScenarioSteps: number | undefined;
  let status = 'stopped';
  let failure: string | undefined;

  async function measure<T extends Pick<ModelCall, 'usage' | 'finishReason' | 'completionAttempts' | 'timedOutAttempts'> & { model: string }>(seat: number, tier: ModelCall['tier'], run: () => Promise<T>) {
    deadline.throwIfAborted();
    const t = performance.now();
    let response: T | undefined;
    let error: string | undefined;
    try {
      response = await run();
      return response;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      const { usage = null, model, finishReason, completionAttempts, timedOutAttempts } = response ?? {};
      const entry = { seat, scenario, tier, usage, model, finishReason, completionAttempts, timedOutAttempts, ms: performance.now() - t, error };
      calls.push(entry);
      log('model', entry);
    }
  }

  const roundMemory = new TacticalMemoryStore(path.join(dir, 'round-assessment'));
  const seats = presets.map((preset, n) => {
    const name = `${accountPrefix}_${id}_${n + 1}`;
    const system1 = new SystemOneClient(cfg.system1, deadline, () => log('throttle', { scenario, seat: n + 1, tier: 'L1', status: 429 }));
    const system2 = createSystem2Client(cfg.system2, deadline, () => log('throttle', { scenario, seat: n + 1, tier: 'L2', status: 429 }));
    if (!system1.isEnabled || !system2.isConfigured) throw new Error('Both live model deployments must be configured');
    const memory = new TacticalMemoryStore(path.join(dir, `seat-${n + 1}`));
    return {
      n: n + 1, playerId: '', preset, deck: preset.decklist, xpSpent: 0,
      api: new ArkhamApiClient(base.origin, name, `${name}@local.arkham`, randomBytes(24).toString('hex'), deadline),
      memory, narrator: new TurnNarrator(),
      router: new DecisionRouter(cfg, {
        isEnabled: system1.isEnabled, deploymentName: system1.deploymentName,
        evaluateChoice: (input) => measure(n + 1, 'L1', () => system1.evaluateChoice(input)),
      }, {
        provider: system2.provider, modelName: system2.modelName, isConfigured: system2.isConfigured,
        complete: (messages, options) => measure(n + 1, 'L2', () => system2.complete(messages, options)),
      }, memory, new DecisionLogger(path.join(dir, `seat-${n + 1}`)), roundMemory),
    };
  });
  const partner = (n: number) => seats[n === 1 ? 1 : 0];
  const guard = questionGuard();
  const compute: object[] = [];
  let prevCpu = process.cpuUsage();
  let prevSample = performance.now();
  let sampling: Promise<void> | undefined;
  async function sample() {
    const now = performance.now();
    const cpu = process.cpuUsage(prevCpu);
    prevCpu = process.cpuUsage();
    const node = { cpuPercent: (cpu.user + cpu.system) / ((now - prevSample) * 10), rssMiB: process.memoryUsage.rss() / 2 ** 20 };
    prevSample = now;
    let docker: unknown;
    if (values['docker-stats']) {
      try {
        const { stdout } = await exec('docker', [
          'stats', '--no-stream', '--format', '{{json .}}', 'arkham-local-ai-web-1', 'arkham-local-ai-db-1',
        ], { timeout: 5000, signal: deadline, windowsHide: true });
        docker = stdout.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
      } catch (e) {
        console.warn('[dual-ai] Docker sample unavailable:', e instanceof Error ? e.message : String(e));
      }
    }
    const row = { scenario, elapsedMs: now - started, node, docker };
    compute.push(row);
    log('compute', row);
  }
  const sampler = setInterval(() => {
    if (!sampling) sampling = sample().finally(() => { sampling = undefined; });
  }, 5000);

  try {
    await Promise.all(seats.map(({ api }) => api.ensureAuthenticated()));
    gameId = await seats[0].api.createCampaign(difficulty, `Dual AI ${difficulty} ${id}`);
    console.log(`[dual-ai] Game ${gameId} | ${dir}`);
    log('game', { gameId, difficulty, seconds, maxSteps, seats: seats.map((s) => s.preset.investigatorNameEn), presetIds: presets.map((p) => p.id), models: seats[0].router.modelsInfo });
    await seats[1].api.joinGame(gameId);
    const wsUrl = new URL(`/api/v1/arkham/games/${gameId}`, base);
    wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = seats[0].api.getToken();
    if (token) {
      wsUrl.searchParams.set('token', token);
      spectatorSocket = new WebSocket(wsUrl, { handshakeTimeout: 5000 });
      spectatorSocket.on('open', () => log('spectate', { status: 'connected' }));
      spectatorSocket.on('error', () => console.warn('[dual-ai] Player WebSocket unavailable; HTTP play will continue'));
    }
    for (const seat of seats) seat.playerId = (await seat.api.fetchGame(gameId)).playerId;
    if (!seats[0].playerId || !seats[1].playerId || seats[0].playerId === seats[1].playerId) {
      throw new Error('Backend did not assign two different player IDs');
    }
    for (;;) {
      deadline.throwIfAborted();
      const game = (await seats[0].api.fetchGame(gameId)).game;
      lastGame = game;
      const nextScenario = currentScenario(game);
      if (nextScenario && scenario !== nextScenario) {
        elapsed[scenario] = performance.now() - scenarioStarted;
        scenarioStarted = performance.now();
        scenario = nextScenario;
        rounds = 0;
        phase = undefined;
        lastScenarioSteps = undefined;
        seats.forEach((s) => { s.narrator = new TurnNarrator(); });
        console.log(`[dual-ai] Scenario ${scenario}`);
      }
      if (game.phase === 'InvestigationPhase' && phase !== game.phase && !game.inSetup) rounds++;
      phase = game.phase;
      if (nextScenario) scenarios[scenario] = snapshot(game, rounds, seats);
      else if (scenarios[scenario]) {
        const transition = snapshot(game, rounds, seats);
        scenarios[scenario] = {
          ...transition,
          rounds: scenarios[scenario].rounds,
          roundSource: scenarios[scenario].roundSource,
          steps: scenarios[scenario].steps,
        };
      }
      const ownMemory = `${gameId}-${scenario}`;
      const sync = (n: number, text: string) => {
        const message = `${seats[n - 1].preset.investigatorNameZh}：${text.slice(0, 360)}`;
        partner(n).memory.appendChat(ownMemory, 'user', message, { fromAiPartner: true });
        log('sync', { scenario, step: game.scenarioSteps, seat: n, message });
      };
      for (const seat of seats) {
        const summary = seat.narrator.observeGame({ ...game, id: ownMemory }, seat.playerId, db);
        if (summary) {
          seat.memory.appendTurnSummary(ownMemory, summary);
          partner(seat.n).memory.appendTurnSummary(ownMemory, summary);
          sync(seat.n, summary.summaryZh);
        }
      }
      if (game.gameState.tag === 'IsOver') { status = 'completed'; break; }
      if (submitted >= maxSteps) throw new Error(`Submission cap of ${maxSteps} reached`);
      const candidate = seats.flatMap((seat) => {
        const raw = game.question[seat.playerId];
        if (!raw) return [];
        const question = formatQuestion(raw, game, seat.playerId, db);
        if (question.kind === 'choice' && question.options.length === 0) return [];
        return [{ seat, raw, question }];
      }).sort((a, b) => Number(b.seat.playerId === game.activePlayerId) - Number(a.seat.playerId === game.activePlayerId))[0];
      if (!candidate) {
        guard(`${scenario}:${game.scenarioSteps}:waiting`);
        await sleep(350, undefined, { signal: deadline });
        continue;
      }
      const { seat, raw, question } = candidate;
      const questionTag = unlabel(raw).tag;
      // The exact-step check distinguishes parked/no-op prompts; the second check catches a prompt cycle across engine steps.
      guard(`${scenario}:${game.scenarioSteps}:${seat.n}:${JSON.stringify(raw)}`);
      if (lastScenarioSteps !== game.scenarioSteps) {
        guard(JSON.stringify([scenario, seat.n, game.roundCount ?? rounds, game.phase, raw,
          Object.values(game.investigators).map((i) => [
            i.location ?? i.placement, i.remainingActions, i.tokens, i.hand?.length, i.assignedHealthDamage, i.assignedSanityDamage,
          ]),
          Object.values(game.enemies).map((e) => [e.id, e.tokens, e.exhausted]), game.skillTest, game.totalClues, game.totalDoom]));
      }
      lastScenarioSteps = game.scenarioSteps;
      const t = performance.now();
      let decisionMs: number;
      let outcome: Pick<BrainDecisionOutcome, 'tier' | 'selectedLabelZh' | 'reasoningZh' | 'escalationReason'>;
      if (questionTag === 'ChooseUpgradeDeck') {
        const inv = Object.values(game.investigators).find((i) => i.playerId === seat.playerId);
        if (!inv) throw new Error(`No investigator for seat ${seat.n}'s upgrade prompt`);
        const upgrade = planCampaignUpgrade(seat, inv);
        decisionMs = performance.now() - t;
        deadline.throwIfAborted();
        await seat.api.upgradeDeck(gameId, inv.id, upgrade.added.length ? upgrade.deck : undefined);
        seat.deck = upgrade.deck;
        seat.xpSpent += upgrade.spent;
        outcome = { tier: 'L0', selectedLabelZh: `卡组升级：${upgrade.added.map((c) => db.getCardNameEn(c)).join(', ') || '保留原组'}`,
          reasoningZh: `可用 XP ${upgrade.availableXp}，购买花费 ${upgrade.spent} XP`, escalationReason: null };
      } else {
        if (question.kind === 'unsupported') throw new Error(`Seat ${seat.n}: ${question.reasonZh}`);
        const state = serializeGameState(game, seat.playerId, db, seat.deck);
        state.roundHint = Math.max(1, game.roundCount ?? rounds);
        const selected = question.kind === 'deck' ? {
          tier: 'L0' as const, answerPayload: question.buildAnswer(seat.deck),
          selectedLabelZh: seat.preset.investigatorNameZh, reasoningZh: seat.preset.summaryZh, escalationReason: null,
        } : await seat.router.decide(ownMemory, game.scenarioSteps, state, question, true);
        outcome = selected;
        if (questionTag === 'ContinueCampaign' && selected.answerPayload.tag === 'CampaignStepAnswer') {
          const next = selected.answerPayload.contents;
          const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
          const scenarioState = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
          const current = scenarioState?.campaignStep ?? scenarioState?.step ?? campaign?.step;
          const mayUpgrade = current?.tag === 'ContinueCampaignStep' &&
            (current.contents as { canUpgradeDecks?: boolean } | undefined)?.canUpgradeDecks === true;
          if (mayUpgrade && !upgradesRequested.has(scenario) &&
            hasCampaignUpgrade(seats, Object.values(game.investigators)) &&
            ['ScenarioStep', 'ScenarioStepWithOptions'].includes(next.tag)) {
            upgradesRequested.add(scenario);
            selected.answerPayload = { tag: 'CampaignStepAnswer', contents: {
              tag: 'UpgradeDeckStep', contents: { tag: 'ContinueCampaignStep', contents: { canUpgradeDecks: true, nextStep: next } },
            } };
          }
        }
        decisionMs = performance.now() - t;
        deadline.throwIfAborted();
        await seat.api.submitAnswerHttp(gameId, selected.answerPayload);
        if (selected.escalationReason === 'start_of_turn_3_action_planning') {
          const plan = seat.memory.getOrCreate(ownMemory).activeTurnPlan;
          if (plan) sync(seat.n, plan);
        }
        if ('chatCalloutZh' in selected && selected.chatCalloutZh) sync(seat.n, selected.chatCalloutZh);
        if (isMeaningfulAction({ rawTag: question.rawTag, category: question.category, labelZh: selected.selectedLabelZh })) {
          seat.narrator.recordMeaningfulAction({ ...game, id: ownMemory }, seat.playerId, db, selected.selectedLabelZh, selected.tier);
        }
      }
      const event = { seat: seat.n, scenario, step: game.scenarioSteps, tier: outcome.tier, ms: decisionMs,
        reason: outcome.escalationReason, phase: game.phase, prompt: question.promptEn, label: outcome.selectedLabelZh, reasoning: outcome.reasoningZh };
      submitted++;
      decisions.push(event);
      log('decision', event);
      if (submitted % 25 === 0) console.log(`[dual-ai] ${scenario}: ${submitted} submissions; step ${game.scenarioSteps}`);
    }
  } catch (e) {
    failure = deadline.aborted ? `Wall-clock cap of ${seconds}s reached` : e instanceof Error ? e.message : String(e);
    console.error(`[dual-ai] ${failure}`);
    process.exitCode = 1;
  } finally {
    clearInterval(sampler);
    spectatorSocket?.terminate();
    await sampling;
    elapsed[scenario] = performance.now() - scenarioStarted;
    const scopes = [null, ...new Set([...Object.keys(scenarios), ...decisions.map((d) => d.scenario), ...calls.map((d) => d.scenario)])];
    const stats = Object.fromEntries(scopes.map((code) => [code ?? 'total', Object.fromEntries([null, 1, 2].map((n) => [
      n ?? 'both', {
        decisions: decisionStats(decisions.filter((d) => (!code || d.scenario === code) && (!n || d.seat === n))),
        models: modelBill(calls.filter((d) => (!code || d.scenario === code) && (!n || d.seat === n)), cfg.system2.provider),
      },
    ]))]));
    writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({
      status, failure, gameId, difficulty, submitted, models: seats[0].router.modelsInfo, elapsedMs: performance.now() - started,
      elapsedByScenarioMs: elapsed, lastBoard: lastGame && snapshot(lastGame, rounds, seats), scenarios, stats, compute,
    }, null, 2));
    console.log(`[dual-ai] ${status} | ${path.join(dir, 'summary.json')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('[dual-ai]', e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
