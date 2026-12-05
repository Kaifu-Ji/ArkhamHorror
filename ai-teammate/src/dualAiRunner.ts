import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync, existsSync, readFileSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import WebSocket from 'ws';
import { loadConfig } from './config.js';
import { ArkhamApiClient } from './connector/arkhamApi.js';
import { CardDb, normalizeCardCode } from './data/cardDb.js';
import { PRESET_DECKS, planUpgrade } from './data/presetDecks.js';
import { DecisionRouter, type BrainDecisionOutcome } from './brain/decisionRouter.js';
import { SystemOneClient } from './brain/systemOneClient.js';
import { createSystem2Client, type CompletionOptions } from './brain/systemTwoClient.js';
import type { ModelRequestMeter } from './brain/modelRequestMeter.js';
import { DecisionLogger } from './memory/decisionLogger.js';
import { TacticalMemoryStore } from './memory/tacticalMemory.js';
import { TurnNarrator, isMeaningfulAction } from './memory/turnNarrator.js';
import { formatQuestion } from './translator/choiceFormatter.js';
import { tokenCount } from './translator/tokens.js';
import { decideHeuristic } from './brain/heuristic/heuristicEngine.js';
import { SharedBlackboard } from './brain/heuristic/blackboard.js';
import { serializeGameState } from './translator/stateSerializer.js';
import type { TokenUsage } from './types/ai.js';
import type { ArkhamDBDecklist, RawGame, RawQuestion } from './types/arkham.js';
import { claimRunner, openCampaignBudget, readEvents, writeCheckpoint } from './dualAiPersistence.js';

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

export function questionGuard(limit = 5, visits: [string, number][] = []) {
  return (key: string) => {
    const hash = createHash('sha256').update(key).digest('hex');
    const index = visits.findIndex(([seen]) => seen === hash);
    const count = index < 0 ? 1 : visits.splice(index, 1)[0][1] + 1;
    visits.push([hash, count]);
    if (visits.length > 100) visits.shift();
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
  usd?: number | null;
  purpose?: CompletionOptions['purpose'];
};

type HttpAttempt = { type: 'http_attempt'; seat: number; scenario: string; tier: ModelCall['tier'] };

export function modelBill(calls: ModelCall[], provider = 'azure-foundry') {
  return Object.fromEntries((['L1', 'L2'] as const).map((tier) => {
    const rows = calls.filter((c) => c.tier === tier);
    const usage = rows.flatMap((c) => c.usage ? [c.usage] : []);
    const input = usage.reduce((sum, u) => sum + u.inputTokens, 0);
    const output = usage.reduce((sum, u) => sum + u.outputTokens, 0);
    const cached = usage.reduce((sum, u) => sum + (u.cachedInputTokens ?? 0), 0);
    const usd = rows.some((c) => c.usd != null) ? rows.reduce((total, c) => total + (c.usd ?? 0), 0)
      : tier === 'L1' ? input * 0.042 / 1e6
      : provider === 'azure-foundry' ? (input - cached + cached * 0.05 + output * 5) / 1e6 : null;
    return [tier, {
      ...latency(rows.map((c) => c.ms)), input, output, cached, usd, aud: usd === null ? null : usd * 1.42,
      models: [...new Set(rows.flatMap((c) => c.model ? [c.model] : []))],
      retriedCompletions: rows.filter((c) => (c.completionAttempts ?? 1) > 1).length,
      timedOutAttempts: rows.reduce((total, c) => total + (c.timedOutAttempts ?? 0), 0),
      missingUsage: rows.length - usage.length, failures: rows.filter((c) => c.error).length,
      cachedReported: usage.filter((u) => u.cachedInputTokens !== undefined).length,
      logicalCallsByPurpose: tier === 'L2' ? Object.fromEntries(['opening', 'macro', 'tactical', 'unclassified']
        .map((purpose) => [purpose, rows.filter((c) => (c.purpose ?? 'unclassified') === purpose).length])) : undefined,
    }];
  }));
}

type Decision = {
  seat: number; scenario: string; step: number; tier: BrainDecisionOutcome['tier']; ms: number;
  reason: string | null; phase: string; prompt: string; label: string; reasoning: string;
  mutation?: string;
};

type RunCheckpoint = {
  id: string; backend: string; difficulty: 'Standard' | 'Hard'; presetIds: string[];
  provider: string; model: string; reasoningEffort: string;
  seconds: number; maxSteps: number; gameId?: string; joined: boolean; ended?: boolean;
  activeMs: number; scenario: string; rounds: number; phase?: string;
  budgetFile?: string; maxUsd?: number;
  dockerStats: boolean; creationStartedAt?: number; joinStartedAt?: number; visits: [string, number][];
  scenarios: Record<string, ReturnType<typeof snapshot>>; elapsed: Record<string, number>;
  upgradesRequested: string[]; passwords: string[];
  seats: Array<{ deck: ArkhamDBDecklist; xpSpent: number }>;
  pending?: { event: Decision; sentAt: number; question: string; addsUpgradeStep: boolean; upgrade?: { deck: ArkhamDBDecklist; xpSpent: number } };
};

function billedMicros(tier: ModelCall['tier'], provider: string, usage: TokenUsage, peak = false) {
  const cached = usage.cachedInputTokens ?? 0;
  if (tier === 'L1') return (usage.inputTokens - cached) * 0.042 + cached * 0.042;
  if (provider === 'deepseek') return ((usage.inputTokens - cached) * 0.15 + cached * 0.003 + usage.outputTokens * 0.6) * (peak ? 2 : 1);
  return usage.inputTokens - cached + cached * 0.05 + usage.outputTokens * 5;
}

function deepseekPeak(now: Date) {
  const day = now.getUTCDay(), hour = now.getUTCHours();
  return day > 0 && day < 6 && (hour >= 1 && hour < 4 || hour >= 6 && hour < 10);
}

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

function localBackend(url: string) {
  const base = new URL(url);
  if (!['http:', 'https:'].includes(base.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.port === '3110') {
    throw new Error('Dual-AI runner requires a loopback Arkham web backend distinct from port 3110');
  }
  return base;
}

async function main() {
  const { values } = parseArgs({ options: {
    difficulty: { type: 'string', default: 'Standard' },
    'max-seconds': { type: 'string' },
    'max-steps': { type: 'string', default: '1200' },
    'output-dir': { type: 'string' },
    'seat-1': { type: 'string', default: DUAL_AI_PRESET_IDS[0] },
    'seat-2': { type: 'string', default: DUAL_AI_PRESET_IDS[1] },
    'docker-stats': { type: 'boolean', default: false },
    resume: { type: 'string' },
    'retire-run': { type: 'string' },
    'retire-game': { type: 'string' },
    'budget-file': { type: 'string' },
    'max-usd': { type: 'string', default: '10' },
    'min-remaining-usd': { type: 'string', default: '0' },
  } });
  const cfg = loadConfig();
  const resumeDir = values.resume ? path.resolve(values.resume) : undefined;
  const storage = fileURLToPath(new URL('../data', import.meta.url));
  const assertRunDir = (dir: string) => {
    const relative = path.relative(storage, dir);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !path.basename(dir).startsWith('dual-ai-')) {
      throw new Error('Dual-AI run must stay under ai-teammate/data');
    }
  };
  if (values['retire-run'] || values['retire-game']) {
    if (resumeDir || !values['retire-run'] || !values['retire-game'] || !values['budget-file']) {
      throw new Error('Retirement requires --retire-run, --retire-game and --budget-file without --resume');
    }
    const dir = path.resolve(values['retire-run']);
    const ledger = path.resolve(values['budget-file']);
    assertRunDir(dir);
    if (path.relative(storage, path.dirname(ledger)) !== '' || !path.basename(ledger).endsWith('.json') || !existsSync(ledger)) {
      throw new Error('Retirement requires an existing shared budget ledger directly under the local data directory');
    }
    const checkpoint = path.join(dir, 'checkpoint');
    if (!existsSync(`${checkpoint}.json`)) throw new Error('No checkpoint in requested run directory');
    const releaseRun = claimRunner(checkpoint);
    try {
      const prior: RunCheckpoint = JSON.parse(readFileSync(`${checkpoint}.json`, 'utf8'));
      if (prior.ended || !prior.joined || prior.gameId !== values['retire-game'] || prior.budgetFile !== ledger || prior.maxUsd == null ||
          path.basename(dir) !== `dual-ai-${prior.id}` || (prior.pending && Date.now() - prior.pending.sentAt < 31_000)) {
        throw new Error('Retirement requires the exact stopped, unfinished game and its original shared ledger');
      }
      const releaseLedger = claimRunner(ledger);
      try {
        const base = localBackend(prior.backend);
        const response = await fetch(new URL(`/api/v1/arkham/games/${encodeURIComponent(prior.gameId)}/spectate`, base), {
          signal: AbortSignal.timeout(10_000), redirect: 'error',
        });
        if (!response.ok) throw new Error(`Cannot verify unfinished game: HTTP ${response.status}`);
        const result = await response.json() as { game?: Pick<RawGame, 'id' | 'gameState'> };
        if (result.game?.id !== prior.gameId || result.game.gameState?.tag !== 'IsActive') throw new Error('Game is not an active unfinished campaign');
        const budget = openCampaignBudget(ledger, prior.maxUsd);
        budget.retireRun(prior.id, prior.gameId);
        console.log(`[dual-ai] Retired ${prior.gameId} without releasing spend: ${JSON.stringify(budget.totals)}`);
      } finally {
        releaseLedger();
      }
    } finally {
      releaseRun();
    }
    return;
  }
  if (resumeDir) {
    assertRunDir(resumeDir);
    if (!existsSync(path.join(resumeDir, 'checkpoint.json'))) throw new Error('No checkpoint in requested run directory');
    process.once('exit', claimRunner(path.join(resumeDir, 'checkpoint')));
  }
  const prior: RunCheckpoint | undefined = resumeDir
    ? JSON.parse(readFileSync(path.join(resumeDir, 'checkpoint.json'), 'utf8')) : undefined;
  if (prior?.ended) throw new Error('Campaign already completed');
  const difficulty = prior?.difficulty ?? values.difficulty;
  const presets = (prior?.presetIds ?? [values['seat-1'], values['seat-2']]).map((id) => {
    const preset = PRESET_DECKS.find((entry) => entry.id === id);
    if (!preset) throw new Error(`Unknown preset ID: ${id}`);
    return preset;
  });
  if (presets[0].investigatorCode === presets[1].investigatorCode) throw new Error('Dual-AI seats require different investigators');
  if (difficulty !== 'Standard' && difficulty !== 'Hard') throw new Error('--difficulty must be Standard or Hard');
  const seconds = values['max-seconds'] ? integerFlag('max-seconds', values['max-seconds'], 7200) : prior?.seconds ?? 1800;
  const maxSteps = prior?.maxSteps ?? integerFlag('max-steps', values['max-steps'], 2000);
  const backend = prior?.backend ?? (process.env.ARKHAM_BACKEND_URL || 'http://localhost:3080');
  const base = localBackend(backend);
  if (!['azure-foundry', 'deepseek'].includes(cfg.system2.provider)) throw new Error('Dual-AI runner supports Azure Foundry and DeepSeek System 2');
  const started = performance.now();
  const remainingMs = seconds * 1000 - (prior?.activeMs ?? 0);
  if (remainingMs <= 0) throw new Error(`Wall-clock cap of ${seconds}s reached in prior segments`);
  const deadline = AbortSignal.timeout(Math.ceil(remainingMs));
  const id = prior?.id ?? randomBytes(6).toString('hex');
  const dir = resumeDir ?? path.join(path.resolve(values['output-dir'] ?? cfg.dataDir), `dual-ai-${id}`);
  assertRunDir(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!prior) process.once('exit', claimRunner(path.join(dir, 'checkpoint')));
  const system2Model = cfg.system2.provider === 'azure-foundry' ? cfg.system2.azureFoundry.deployment : cfg.system2.deepseek.model;
  if (cfg.system2.provider === 'deepseek' ? system2Model !== 'deepseek-flash' : !/gpt-6[-.]1-terra$/i.test(system2Model)) {
    throw new Error('No runner pricing configured for this System 2 model');
  }
  if (prior && (prior.provider !== cfg.system2.provider || prior.model !== system2Model || prior.reasoningEffort !== cfg.system2.reasoningEffort)) {
    throw new Error('Resume requires the original System 2 provider, model and reasoning effort');
  }
  const checkpointFile = path.join(dir, 'checkpoint.json');
  const budgetFile = prior?.budgetFile ?? (values['budget-file'] ? path.resolve(values['budget-file']) : undefined);
  const maxUsd = prior?.maxUsd ?? Number(values['max-usd']);
  if (budgetFile && (path.relative(storage, path.dirname(budgetFile)) !== '' || !path.basename(budgetFile).endsWith('.json'))) {
    throw new Error('Shared budget ledger must be directly under the local data directory');
  }
  const cp: RunCheckpoint = prior ?? {
    id, backend: base.origin, difficulty, presetIds: presets.map((p) => p.id),
    provider: cfg.system2.provider, model: system2Model, reasoningEffort: cfg.system2.reasoningEffort,
    seconds, maxSteps, budgetFile, maxUsd, joined: false, activeMs: 0, scenario: campaignScenarios[0], rounds: 0,
    scenarios: {}, elapsed: {}, upgradesRequested: [], passwords: presets.map(() => randomBytes(24).toString('hex')),
    seats: presets.map((preset) => ({ deck: preset.decklist, xpSpent: 0 })),
    dockerStats: values['docker-stats'], visits: [],
  };
  cp.seconds = seconds;
  writeCheckpoint(checkpointFile, cp);
  const priorActiveMs = cp.activeMs;
  const eventFile = path.join(dir, 'events.jsonl');
  if (prior && existsSync(eventFile)) {
    const raw = readFileSync(eventFile);
    if (raw[raw.length - 1] !== 10) truncateSync(eventFile, raw.lastIndexOf(10) + 1);
  }
  const ledger = budgetFile ?? path.join(dir, 'budget.json');
  process.once('exit', claimRunner(ledger));
  const budget = openCampaignBudget(ledger, maxUsd);
  budget.startRun(id, budgetFile ? 5 : 1, Number(values['min-remaining-usd']));
  const log = (type: string, detail: object) => {
    appendFileSync(eventFile, `${JSON.stringify({ type, timestamp: new Date().toISOString(), ...detail })}\n`);
  };
  const db = new CardDb({
    cardsEnPath: cfg.cardsEnPath, cardsZhPath: cfg.cardsZhPath,
    localesEnDir: cfg.localesEnDir, localesZhDir: cfg.localesZhDir,
  });
  const events = readEvents<({ type: 'model' } & ModelCall) | ({ type: 'decision' } & Decision) | HttpAttempt | { type: 'compute' }>(eventFile);
  const calls: ModelCall[] = events.filter((event) => event.type === 'model');
  const decisions: Decision[] = events.filter((event) => event.type === 'decision');
  const httpAttempts = events.filter((event) => event.type === 'http_attempt');
  let spectatorSocket: WebSocket | undefined;
  let gameId = cp.gameId;
  let scenario = cp.scenario;
  const scenarios = cp.scenarios;
  const upgradesRequested = new Set(cp.upgradesRequested);
  const elapsed = cp.elapsed;
  let scenarioStarted = started;
  let submitted = decisions.length;
  let rounds = cp.rounds;
  let phase = cp.phase;
  let lastGame: RawGame | undefined;
  let lastScenarioSteps: number | undefined;
  let status = 'stopped';
  let failure: string | undefined;
  let budgetFailure: unknown;
  const meter = (seat: number, tier: ModelCall['tier']): ModelRequestMeter => (body, maxOutputTokens) => {
    const protect = <T>(run: () => T): T => {
      if (budgetFailure) throw budgetFailure;
      try { return run(); } catch (error) {
        budgetFailure = error;
        throw error;
      }
    };
    const bounds = { inputTokens: Buffer.byteLength(body) + 4096, outputTokens: maxOutputTokens };
    const settle = protect(() => budget.reserve(Math.ceil(billedMicros(tier, cfg.system2.provider, bounds, true))));
    httpAttempts.push({ type: 'http_attempt', seat, scenario, tier });
    log('http_attempt', { seat, scenario, tier });
    return (usage) => protect(() => settle(usage ? Math.ceil(billedMicros(tier, cfg.system2.provider, usage, true)) : null));
  };

  function checkpoint() {
    Object.assign(cp, { gameId, scenario, rounds, phase, upgradesRequested: [...upgradesRequested], activeMs: priorActiveMs + performance.now() - started });
    writeCheckpoint(checkpointFile, cp);
  }

  function recordDecision(event: Decision) {
    if (!decisions.some((previous) => previous.mutation === event.mutation)) {
      decisions.push(event);
      submitted++;
      log('decision', event);
    }
  }

  const waitForPreviousWrite = (sentAt: number) => sleep(
    Math.max(0, sentAt + 31_000 - Date.now()), undefined, { signal: deadline },
  );

  async function measure<T extends Pick<ModelCall, 'usage' | 'finishReason' | 'completionAttempts' | 'timedOutAttempts'> & { model: string }>(
    seat: number, tier: ModelCall['tier'], run: () => Promise<T>, purpose?: ModelCall['purpose'],
  ) {
    deadline.throwIfAborted();
    const t = performance.now();
    const date = new Date();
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
      const usd = usage ? billedMicros(tier, cfg.system2.provider, usage, deepseekPeak(date)) / 1e6 : null;
      const entry = { seat, scenario, tier, usage, model, finishReason, completionAttempts, timedOutAttempts, purpose, usd, ms: performance.now() - t, error };
      calls.push(entry);
      log('model', entry);
    }
  }

  const roundMemory = new TacticalMemoryStore(path.join(dir, 'round-assessment'));
  const seats = presets.map((preset, n) => {
    const name = `${accountPrefix}_${id}_${n + 1}`;
    const system1 = new SystemOneClient(cfg.system1, deadline, () => log('throttle', { scenario, seat: n + 1, tier: 'L1', status: 429 }), meter(n + 1, 'L1'));
    const system2 = createSystem2Client(cfg.system2, deadline, () => log('throttle', { scenario, seat: n + 1, tier: 'L2', status: 429 }), meter(n + 1, 'L2'));
    if (!system1.isEnabled || !system2.isConfigured) throw new Error('Both live model deployments must be configured');
    const memory = new TacticalMemoryStore(path.join(dir, `seat-${n + 1}`));
    return {
      n: n + 1, playerId: '', preset, get deck() { return cp.seats[n].deck; }, set deck(deck) { cp.seats[n].deck = deck; },
      get xpSpent() { return cp.seats[n].xpSpent; }, set xpSpent(xp) { cp.seats[n].xpSpent = xp; },
      api: new ArkhamApiClient(base.origin, name, `${name}@local.arkham`, cp.passwords[n], deadline),
      memory, narrator: new TurnNarrator(),
      router: new DecisionRouter(cfg, {
        isEnabled: system1.isEnabled, deploymentName: system1.deploymentName,
        evaluateChoice: (input) => measure(n + 1, 'L1', () => system1.evaluateChoice(input)),
      }, {
        provider: system2.provider, modelName: system2.modelName, isConfigured: system2.isConfigured,
        complete: (messages, options) => measure(n + 1, 'L2', () => system2.complete(messages, options), options?.purpose),
      }, memory, new DecisionLogger(path.join(dir, `seat-${n + 1}`)), roundMemory),
    };
  });
  const partner = (n: number) => seats[n === 1 ? 1 : 0];
  const guard = questionGuard(5, cp.visits);
  const blackboard = new SharedBlackboard();
  const compute: object[] = events.filter((event) => event.type === 'compute');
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
    if (cp.dockerStats) {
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
    if (!gameId) {
      const name = `Dual AI ${difficulty} ${id}`;
      if (cp.creationStartedAt) {
        await waitForPreviousWrite(cp.creationStartedAt);
        gameId = await seats[0].api.findCampaign(name);
      }
      if (!gameId) {
        cp.creationStartedAt = Date.now();
        checkpoint();
        gameId = await seats[0].api.createCampaign(difficulty, name);
      }
      checkpoint();
      log('game', { gameId, difficulty, seconds, maxSteps, seats: seats.map((s) => s.preset.investigatorNameEn), presetIds: presets.map((p) => p.id), models: seats[0].router.modelsInfo });
    } else log('resume', { gameId, submitted, budget: budget.totals });
    console.log(`[dual-ai] Game ${gameId} | ${dir}`);
    if (!cp.joined) {
      if (cp.joinStartedAt) await waitForPreviousWrite(cp.joinStartedAt);
      if (!await seats[1].api.findGame(gameId)) {
        cp.joinStartedAt = Date.now();
        checkpoint();
        await seats[1].api.joinGame(gameId);
      }
      cp.joined = true;
      checkpoint();
    }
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
    if (cp.pending) await waitForPreviousWrite(cp.pending.sentAt);
    for (;;) {
      if (budgetFailure) throw budgetFailure;
      deadline.throwIfAborted();
      const game = (await seats[0].api.fetchGame(gameId)).game;
      lastGame = game;
      if (cp.pending) {
        const { event, question, upgrade, addsUpgradeStep } = cp.pending;
        const seat = seats[event.seat - 1];
        const applied = decisions.some((d) => d.mutation === event.mutation)
          || game.scenarioSteps !== event.step || JSON.stringify(game.question[seat.playerId]) !== question;
        if (applied) {
          if (upgrade) {
            seat.deck = upgrade.deck;
            seat.xpSpent = upgrade.xpSpent;
          }
          if (addsUpgradeStep) upgradesRequested.add(event.scenario);
          recordDecision(event);
        }
        log('reconcile', { scenario, step: event.step, seat: seat.n, applied, mutation: event.mutation });
        cp.pending = undefined;
        checkpoint();
      }
      const nextScenario = currentScenario(game);
      if (nextScenario && scenario !== nextScenario) {
        elapsed[scenario] = (elapsed[scenario] ?? 0) + performance.now() - scenarioStarted;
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
        const message = `${seats[n - 1].preset.investigatorNameEn}: ${text.slice(0, 360)}`;
        partner(n).memory.appendChat(ownMemory, 'user', message, { fromAiPartner: true });
        log('sync', { scenario, step: game.scenarioSteps, seat: n, message });
      };
      // Partner updates feed the other seat's decision prompts, so they are English board facts only.
      const statusEn = (n: number) => {
        const inv = Object.values(game.investigators).find((i) => i.playerId === seats[n - 1].playerId);
        if (!inv) return 'status unknown';
        const loc = inv.location ?? (typeof inv.placement?.contents === 'string' ? inv.placement.contents : undefined);
        const damage = tokenCount(inv.tokens, 'Damage'), horror = tokenCount(inv.tokens, 'Horror');
        return `round ${game.roundCount ?? rounds} at ${loc ? db.getCardNameEn(game.locations[loc]?.cardCode) : 'unknown'}; ` +
          `health ${inv.health - damage}/${inv.health}, sanity ${inv.sanity - horror}/${inv.sanity}, clues ${tokenCount(inv.tokens, 'Clue')}, ` +
          `resources ${tokenCount(inv.tokens, 'Resource')}, engaged enemies ${inv.engagedEnemies?.length ?? 0}`;
      };
      for (const seat of seats) {
        const summary = seat.narrator.observeGame({ ...game, id: ownMemory }, seat.playerId, db);
        if (summary) {
          seat.memory.appendTurnSummary(ownMemory, summary);
          partner(seat.n).memory.appendTurnSummary(ownMemory, summary);
          sync(seat.n, statusEn(seat.n));
        }
      }
      if (game.gameState.tag === 'IsOver') { status = 'completed'; cp.ended = true; break; }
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
      const eventFor = (outcome: Pick<BrainDecisionOutcome, 'tier' | 'selectedLabelZh' | 'reasoningZh' | 'escalationReason'>): Decision => ({
        seat: seat.n, scenario, step: game.scenarioSteps, tier: outcome.tier, ms: performance.now() - t,
        reason: outcome.escalationReason, phase: game.phase, prompt: question.promptEn, label: outcome.selectedLabelZh,
        reasoning: outcome.reasoningZh, mutation: randomBytes(8).toString('hex'),
      });
      function recordIntent(event: Decision, addsUpgradeStep = false, upgrade?: NonNullable<RunCheckpoint['pending']>['upgrade']) {
        if (budgetFailure) throw budgetFailure;
        deadline.throwIfAborted();
        cp.pending = { event, sentAt: Date.now(), question: JSON.stringify(raw), addsUpgradeStep, upgrade };
        checkpoint();
      }
      let event: Decision;
      if (questionTag === 'ChooseUpgradeDeck') {
        const inv = Object.values(game.investigators).find((i) => i.playerId === seat.playerId);
        if (!inv) throw new Error(`No investigator for seat ${seat.n}'s upgrade prompt`);
        const upgrade = planCampaignUpgrade(seat, inv);
        event = eventFor({ tier: 'L0', selectedLabelZh: `卡组升级：${upgrade.added.map((c) => db.getCardNameEn(c)).join(', ') || '保留原组'}`,
          reasoningZh: `可用 XP ${upgrade.availableXp}，购买花费 ${upgrade.spent} XP`, escalationReason: null });
        recordIntent(event, false, { deck: upgrade.deck, xpSpent: seat.xpSpent + upgrade.spent });
        await seat.api.upgradeDeck(gameId, inv.id, upgrade.added.length ? upgrade.deck : undefined);
        seat.deck = upgrade.deck;
        seat.xpSpent += upgrade.spent;
      } else {
        if (question.kind === 'unsupported') throw new Error(`Seat ${seat.n}: ${question.reasonZh}`);
        const state = serializeGameState(game, seat.playerId, db, seat.deck, Math.max(1, rounds));
        const selected = question.kind === 'deck' ? {
          tier: 'L0' as const, answerPayload: question.buildAnswer(seat.deck),
          selectedLabelZh: seat.preset.investigatorNameZh, reasoningZh: seat.preset.summaryZh, escalationReason: null,
        } : await seat.router.decide(ownMemory, game.scenarioSteps, state, question, true, { partnerKind: 'ai', engine: (q) => {
          const d = decideHeuristic({ game, playerId: seat.playerId, question: q, db, blackboard });
          return d ? { answerIndex: d.answerPayload.tag === 'Answer' ? d.answerPayload.contents.choice : null, notesEn: '' } : null;
        } });
        let addsUpgradeStep = false;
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
            addsUpgradeStep = true;
            selected.answerPayload = { tag: 'CampaignStepAnswer', contents: {
              tag: 'UpgradeDeckStep', contents: { tag: 'ContinueCampaignStep', contents: { canUpgradeDecks: true, nextStep: next } },
            } };
          }
        }
        event = eventFor(selected);
        recordIntent(event, addsUpgradeStep);
        await seat.api.submitAnswerHttp(gameId, selected.answerPayload);
        if (addsUpgradeStep) upgradesRequested.add(scenario);
        if (isMeaningfulAction({ rawTag: question.rawTag, category: question.category, labelZh: selected.selectedLabelZh })) {
          seat.narrator.recordMeaningfulAction({ ...game, id: ownMemory }, seat.playerId, db, selected.selectedLabelZh, selected.tier);
        }
      }
      recordDecision(event);
      cp.pending = undefined;
      checkpoint();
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
    elapsed[scenario] = (elapsed[scenario] ?? 0) + performance.now() - scenarioStarted;
    checkpoint();
    const scopes = [null, ...new Set([...Object.keys(scenarios), ...decisions.map((d) => d.scenario), ...calls.map((d) => d.scenario)])];
    const stats = Object.fromEntries(scopes.map((code) => [code ?? 'total', Object.fromEntries([null, 1, 2].map((n) => [
      n ?? 'both', {
        decisions: decisionStats(decisions.filter((d) => (!code || d.scenario === code) && (!n || d.seat === n))),
        models: modelBill(calls.filter((d) => (!code || d.scenario === code) && (!n || d.seat === n)), cfg.system2.provider),
        httpAttempts: Object.fromEntries(['L1', 'L2'].map((tier) => [tier, httpAttempts
          .filter((d) => d.tier === tier && (!code || d.scenario === code) && (!n || d.seat === n)).length])),
      },
    ]))]));
    writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({
      status, failure, gameId, difficulty, submitted, models: seats[0].router.modelsInfo, elapsedMs: cp.activeMs, budget: budget.totals,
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
