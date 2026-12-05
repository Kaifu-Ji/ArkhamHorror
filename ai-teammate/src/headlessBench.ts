import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { ArkhamApiClient } from './connector/arkhamApi.js';
import { CardDb, normalizeCardCode } from './data/cardDb.js';
import { PRESET_DECKS } from './data/presetDecks.js';
import { decideHeuristic, type Ambiguity, type HeuristicCandidate } from './brain/heuristic/heuristicEngine.js';
import { SharedBlackboard } from './brain/heuristic/blackboard.js';
import type { EscalationReason } from './brain/heuristic/escalation.js';
import { formatQuestion, type FormattedQuestion } from './translator/choiceFormatter.js';
import { tokenCount } from './translator/tokens.js';
import { hasCampaignUpgrade, planCampaignUpgrade, questionGuard } from './dualAiRunner.js';
import type { AnswerPayload, ArkhamDBDecklist, RawGame, RawQuestion } from './types/arkham.js';

export type BenchMode = 'heuristic' | 'hybrid';
/** Both bench seats are AI: shared triggers (acts, story, turn order, campaign) are answered automatically. */
export const BENCH_PARTNER_KIND = 'ai' as const;

export interface BenchSeat {
  n: number;
  playerId: string;
  presetId: string;
  investigatorCode: string;
  deck: ArkhamDBDecklist;
  xpSpent: number;
}

export interface BenchDecision {
  answerPayload: AnswerPayload;
  label: string;
  reason: string;
  tier: 'L0' | 'H' | 'L2' | 'H-fallback';
  ambiguity?: Ambiguity | EscalationReason;
  ranked?: HeuristicCandidate[];
  usd?: number;
  ms?: number;
}

export interface BenchDecider {
  decide(args: { seat: BenchSeat; game: RawGame; question: FormattedQuestion; gameId: string; scenario: string; round: number }): Promise<BenchDecision>;
  spentUsd?(gameId?: string): number;
  stats?(): object;
  close?(): Promise<void>;
}

export interface ScenarioRecord {
  code: string;
  startedAtMs: number;
  elapsedMs: number;
  rounds: number;
  steps: number;
  defeated: string[];
  /** Defeated by damage/horror (as opposed to being flagged defeated by a scenario-ending effect). */
  harmed: string[];
  resigned: string[];
  resolution?: string;
  cause?: string;
}

export interface RunResult {
  run: number;
  id: string;
  gameId?: string;
  mode: BenchMode;
  difficulty: 'Standard' | 'Hard';
  status: 'completed' | 'failed';
  outcome?: string;
  failure?: string;
  elapsedMs: number;
  submitted: number;
  tiers: Record<string, number>;
  ambiguity: Record<string, number>;
  scenarios: ScenarioRecord[];
  recordedSets: Record<string, number>;
  recordedSetValues: Record<string, string[]>;
  records: string[];
  usd: number;
  investigators: Array<{ code: string; physicalTrauma?: number; mentalTrauma?: number; xp?: number; eliminated?: boolean }>;
}

const scenarioOf = (game: RawGame) => normalizeCardCode((game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That)?.id);
const campaignOf = (game: RawGame) => game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;

function unlabel(question: RawQuestion): RawQuestion {
  while (question.question && ['QuestionLabel', 'QuestionWithSource', 'PayCostQuestion'].includes(question.tag)) question = question.question;
  return question;
}

function resolutionLabel(value: unknown): string {
  if (!value || typeof value !== 'object') return String(value ?? 'unknown');
  const v = value as { tag?: string; contents?: unknown };
  return v.tag === 'Resolution' ? `R${String(v.contents)}` : v.tag ?? 'unknown';
}

/** Campaign log facts (generic: counts every recorded set and plain record). */
function campaignFacts(game: RawGame) {
  const log = campaignOf(game)?.log as { recorded?: unknown; recordedSets?: unknown } | undefined;
  const sets: Record<string, number> = {};
  const values: Record<string, string[]> = {};
  const rs = log?.recordedSets;
  const entries: Array<[string, unknown]> = Array.isArray(rs) ? rs as Array<[string, unknown]> : rs && typeof rs === 'object' ? Object.entries(rs) : [];
  const name = (k: unknown): string => typeof k === 'string' ? k
    : k && typeof k === 'object' && 'contents' in k && typeof (k as { contents: unknown }).contents === 'string' ? (k as { contents: string }).contents
      : k && typeof k === 'object' && 'tag' in k ? String((k as { tag: unknown }).tag) : JSON.stringify(k);
  const item = (x: unknown): string => typeof x === 'string' ? x
    : x && typeof x === 'object' && 'recordVal' in x ? item((x as { recordVal: unknown }).recordVal)
      : x && typeof x === 'object' && 'contents' in x ? item((x as { contents: unknown }).contents) : JSON.stringify(x);
  for (const [key, list] of entries) {
    const arr = Array.isArray(list) ? list : [];
    sets[name(key)] = arr.length;
    values[name(key)] = arr.map(item);
  }
  const recorded = Array.isArray(log?.recorded) ? (log!.recorded as unknown[]).map(name) : [];
  return { sets, values, recorded };
}

export function heuristicDecider(db: CardDb, blackboards: Map<string, SharedBlackboard>): BenchDecider {
  return {
    async decide({ seat, game, question, gameId }) {
      const t = performance.now();
      const bb = blackboards.get(gameId) ?? new SharedBlackboard();
      blackboards.set(gameId, bb);
      const d = decideHeuristic({ game, playerId: seat.playerId, question, db, blackboard: bb });
      if (!d) throw new Error(`Heuristic engine cannot answer ${question.rawTag}`);
      return {
        answerPayload: d.answerPayload, label: d.label, reason: d.reason, ambiguity: d.ambiguity,
        ranked: d.ranked.slice(0, 14), tier: d.ranked.length ? 'H' : 'L0', ms: performance.now() - t,
      };
    },
  };
}

export interface RunOptions {
  run: number;
  base: URL;
  db: CardDb;
  mode: BenchMode;
  difficulty: 'Standard' | 'Hard';
  presetIds: [string, string];
  maxSteps: number;
  maxScenarioSteps: number;
  maxBoardRepeats: number;
  capture?: RegExp;
  maxSeconds: number;
  dir: string;
  trace: boolean;
  decider: BenchDecider;
  onGame?: (gameId: string) => void;
}

export async function runCampaign(o: RunOptions): Promise<RunResult> {
  const id = randomBytes(5).toString('hex');
  const deadline = AbortSignal.timeout(o.maxSeconds * 1000);
  const presets = o.presetIds.map((pid) => {
    const preset = PRESET_DECKS.find((p) => p.id === pid);
    if (!preset) throw new Error(`Unknown preset ${pid}`);
    return preset;
  });
  const seats: Array<BenchSeat & { api: ArkhamApiClient }> = presets.map((preset, i) => {
    const name = `arkham_bench_${id}_${i + 1}`;
    return {
      n: i + 1, playerId: '', presetId: preset.id, investigatorCode: preset.investigatorCode,
      deck: preset.decklist, xpSpent: 0,
      api: new ArkhamApiClient(o.base.origin, name, `${name}@local.arkham`, randomBytes(18).toString('hex'), deadline),
    };
  });
  const started = performance.now();
  const traceFile = path.join(o.dir, `run-${o.run}.trace.jsonl`);
  const result: RunResult = {
    run: o.run, id, mode: o.mode, difficulty: o.difficulty, status: 'failed', elapsedMs: 0, submitted: 0,
    tiers: {}, ambiguity: {}, scenarios: [], recordedSets: {}, recordedSetValues: {}, records: [], usd: 0, investigators: [],
  };
  const guard = questionGuard(6);
  const boardSeen = new Map<string, number>();
  let scenario: ScenarioRecord | undefined;
  let phase: string | undefined;
  let lastGame: RawGame | undefined;
  let waits = 0;
  const upgraded = new Set<string>();
  const closeScenario = (game: RawGame) => {
    if (!scenario) return;
    scenario.elapsedMs = performance.now() - started - scenario.startedAtMs;
    const res = campaignOf(game)?.resolutions as Record<string, unknown> | undefined;
    const key = Object.keys(res ?? {}).find((k) => normalizeCardCode(k) === scenario!.code);
    scenario.resolution = key ? resolutionLabel(res![key]) : 'unresolved';
    const total = Object.keys(game.investigators).length;
    const allOut = Object.values(game.investigators).every((i) => scenario!.defeated.includes(i.id) || scenario!.resigned.includes(i.id));
    scenario.cause = scenario.harmed.length === total ? 'all_defeated'
      : scenario.resolution.startsWith('R') ? (scenario.harmed.length ? 'resolved_with_defeats' : 'resolved')
        : allOut && scenario.resigned.length ? 'resigned_no_resolution' : 'agenda_clock';
  };
  try {
    await Promise.all(seats.map((s) => s.api.ensureAuthenticated()));
    const gameId = await seats[0].api.createCampaign(o.difficulty, `Bench ${o.mode} ${o.difficulty} ${id}`);
    result.gameId = gameId;
    o.onGame?.(gameId);
    await seats[1].api.joinGame(gameId);
    for (const s of seats) s.playerId = (await s.api.fetchGame(gameId)).playerId;
    if (seats[0].playerId === seats[1].playerId) throw new Error('Backend did not assign two player IDs');
    for (;;) {
      deadline.throwIfAborted();
      const game = (await seats[0].api.fetchGame(gameId)).game;
      lastGame = game;
      const code = scenarioOf(game);
      if (code && code !== scenario?.code) {
        if (scenario) closeScenario(game);
        scenario = { code, startedAtMs: performance.now() - started, elapsedMs: 0, rounds: 0, steps: 0, defeated: [], harmed: [], resigned: [] };
        result.scenarios.push(scenario);
        phase = undefined;
      }
      if (scenario) {
        if (game.phase === 'InvestigationPhase' && phase !== game.phase && !game.inSetup) scenario.rounds++;
        phase = game.phase;
        for (const inv of Object.values(game.investigators)) {
          if (inv.defeated && !scenario.defeated.includes(inv.id)) {
            scenario.defeated.push(inv.id);
            const hp = inv.health - tokenCount(inv.tokens, 'Damage') - (inv.assignedHealthDamage ?? 0);
            const san = inv.sanity - tokenCount(inv.tokens, 'Horror') - (inv.assignedSanityDamage ?? 0);
            if (hp <= 0 || san <= 0) scenario.harmed.push(inv.id);
          }
          if (inv.resigned && !scenario.resigned.includes(inv.id)) scenario.resigned.push(inv.id);
        }
      }
      if (game.gameState.tag === 'IsOver') { result.status = 'completed'; break; }
      if (result.submitted >= o.maxSteps) throw new Error(`loop breaker: game step cap ${o.maxSteps}`);
      if (scenario && scenario.steps >= o.maxScenarioSteps) throw new Error(`loop breaker: scenario step cap ${o.maxScenarioSteps}`);
      const candidate = seats.flatMap((seat) => {
        const raw = game.question[seat.playerId];
        if (!raw) return [];
        const question = formatQuestion(raw, game, seat.playerId, o.db);
        if (question.kind === 'choice' && question.options.length === 0) return [];
        return [{ seat, raw, question }];
      }).sort((a, b) => Number(b.seat.playerId === game.activePlayerId) - Number(a.seat.playerId === game.activePlayerId))[0];
      if (!candidate) {
        if (++waits > 300) throw new Error('stuck: no actionable question for 300 polls');
        await sleep(120, undefined, { signal: deadline });
        continue;
      }
      waits = 0;
      const { seat, raw, question } = candidate;
      const tag = unlabel(raw).tag;
      guard(`${scenario?.code}:${game.scenarioSteps}:${seat.n}:${JSON.stringify(raw)}`);
      // Board-cycle breaker: the same public board + prompt recurring many times means a no-progress loop.
      const boardSig = createHash('sha1').update(JSON.stringify([
        scenario?.code, game.roundCount, game.phase, seat.n, tag,
        Object.values(game.investigators).map((i) => [i.location ?? i.placement, i.remainingActions, i.tokens, i.hand?.length, i.assets?.length]),
        Object.values(game.enemies).map((e) => [e.id, e.tokens, e.exhausted, e.placement]),
        Object.values(game.assets).map((a) => [a.id, a.tokens, a.exhausted]),
      ])).digest('hex');
      const seen = (boardSeen.get(boardSig) ?? 0) + 1;
      boardSeen.set(boardSig, seen);
      if (seen > o.maxBoardRepeats) throw new Error(`loop breaker: identical board+prompt seen ${seen} times (${question.category})`);
      if (o.capture && question.kind === 'choice' && question.options.some((op) => o.capture!.test(op.labelEn))) {
        mkdirSync(path.join(o.dir, 'fixtures'), { recursive: true });
        writeFileSync(path.join(o.dir, 'fixtures', `run-${o.run}-step-${result.submitted + 1}.json`),
          JSON.stringify({ playerId: seat.playerId, question: raw, game }));
      }
      let decision: BenchDecision;
      if (tag === 'ChooseUpgradeDeck') {
        const inv = Object.values(game.investigators).find((i) => i.playerId === seat.playerId);
        if (!inv) throw new Error('No investigator for upgrade');
        const up = planCampaignUpgrade(seat, inv);
        await seat.api.upgradeDeck(gameId, inv.id, up.added.length ? up.deck : undefined);
        seat.deck = up.deck;
        seat.xpSpent += up.spent;
        decision = { answerPayload: { tag: 'Answer', contents: { choice: 0, playerId: seat.playerId, questionVersion: 0 } }, label: `upgrade +${up.added.join(',')}`, reason: `xp ${up.availableXp}`, tier: 'L0' };
      } else {
        if (question.kind === 'unsupported') throw new Error(`unsupported prompt ${question.rawTag}`);
        decision = question.kind === 'deck'
          ? { answerPayload: question.buildAnswer(seat.deck), label: seat.presetId, reason: 'preset deck', tier: 'L0' }
          : await o.decider.decide({ seat, game, question, gameId, scenario: scenario?.code ?? '', round: scenario?.rounds ?? 0 });
        if (tag === 'ContinueCampaign' && decision.answerPayload.tag === 'CampaignStepAnswer') {
          const next = decision.answerPayload.contents;
          const sc = game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That;
          const current = sc?.campaignStep ?? sc?.step ?? campaignOf(game)?.step;
          const mayUpgrade = current?.tag === 'ContinueCampaignStep' && (current.contents as { canUpgradeDecks?: boolean } | undefined)?.canUpgradeDecks === true;
          const key = scenario?.code ?? '';
          if (mayUpgrade && !upgraded.has(key) && hasCampaignUpgrade(seats, Object.values(game.investigators)) &&
            ['ScenarioStep', 'ScenarioStepWithOptions'].includes(next.tag)) {
            upgraded.add(key);
            decision.answerPayload = { tag: 'CampaignStepAnswer', contents: {
              tag: 'UpgradeDeckStep', contents: { tag: 'ContinueCampaignStep', contents: { canUpgradeDecks: true, nextStep: next } },
            } };
          }
        }
        await seat.api.submitAnswerHttp(gameId, decision.answerPayload);
      }
      result.submitted++;
      if (scenario) scenario.steps++;
      result.tiers[decision.tier] = (result.tiers[decision.tier] ?? 0) + 1;
      if (decision.ambiguity && decision.ambiguity !== 'none') result.ambiguity[decision.ambiguity] = (result.ambiguity[decision.ambiguity] ?? 0) + 1;
      if (o.trace) {
        const me = Object.values(game.investigators).find((i) => i.playerId === seat.playerId);
        const at = me?.location ?? (typeof me?.placement?.contents === 'string' ? me.placement.contents : undefined);
        appendFileSync(traceFile, `${JSON.stringify({
          step: result.submitted, seat: seat.n, scenario: scenario?.code, round: scenario?.rounds, phase: game.phase,
          category: question.category, tag, prompt: question.promptEn.slice(0, 160), label: decision.label, reason: decision.reason,
          tier: decision.tier, ambiguity: decision.ambiguity, ranked: decision.ranked?.map((r) => [r.score, r.label.slice(0, 90), r.why]),
          me: me && {
            loc: at ? o.db.getCardNameEn(game.locations[at]?.cardCode) : null, hp: me.health - tokenCount(me.tokens, 'Damage'),
            san: me.sanity - tokenCount(me.tokens, 'Horror'), actions: me.remainingActions,
            res: tokenCount(me.tokens, 'Resource'), clues: tokenCount(me.tokens, 'Clue'), engaged: me.engagedEnemies?.length,
          },
          doom: game.totalDoom, clues: game.totalClues,
        })}\n`);
      }
    }
  } catch (e) {
    result.failure = deadline.aborted ? `time cap ${o.maxSeconds}s` : e instanceof Error ? e.message : String(e);
  } finally {
    if (lastGame) {
      closeScenario(lastGame);
      result.outcome = lastGame.outcome?.result ?? undefined;
      const facts = campaignFacts(lastGame);
      result.recordedSets = facts.sets;
      result.recordedSetValues = facts.values;
      result.records = facts.recorded;
      result.investigators = Object.values(lastGame.investigators).map((i) => ({
        code: i.cardCode, physicalTrauma: i.physicalTrauma, mentalTrauma: i.mentalTrauma, xp: i.xp, eliminated: i.eliminated,
      }));
    }
    result.elapsedMs = performance.now() - started;
    result.usd = o.decider.spentUsd?.(result.gameId) ?? 0;
    writeFileSync(path.join(o.dir, `run-${o.run}.json`), JSON.stringify(result, null, 2));
  }
  return result;
}

const pct = (n: number, d: number) => d ? `${Math.round((100 * n) / d)}%` : '-';

export function summarize(results: RunResult[]) {
  const n = results.length;
  const won = results.filter((r) => r.outcome === 'Won').length;
  const completed = results.filter((r) => r.status === 'completed').length;
  const codes = [...new Set(results.flatMap((r) => r.scenarios.map((s) => s.code)))];
  const perScenario = codes.map((code) => {
    const rows = results.flatMap((r) => r.scenarios.filter((s) => s.code === code));
    const res: Record<string, number> = {};
    const causes: Record<string, number> = {};
    for (const s of rows) {
      res[s.resolution ?? '?'] = (res[s.resolution ?? '?'] ?? 0) + 1;
      causes[s.cause ?? '?'] = (causes[s.cause ?? '?'] ?? 0) + 1;
    }
    const avg = (f: (s: ScenarioRecord) => number) => rows.length ? rows.reduce((a, s) => a + f(s), 0) / rows.length : 0;
    return {
      code, played: rows.length, resolutions: res, causes,
      winRate: pct(rows.filter((s) => s.cause?.startsWith('resolved')).length, rows.length),
      avgRounds: avg((s) => s.rounds), avgSeconds: avg((s) => s.elapsedMs / 1000), avgDefeats: avg((s) => s.harmed.length),
    };
  });
  const setKeys = [...new Set(results.flatMap((r) => Object.keys(r.recordedSets)))];
  const sets = Object.fromEntries(setKeys.map((k) => [k, results.reduce((a, r) => a + (r.recordedSets[k] ?? 0), 0) / Math.max(1, n)]));
  const failures: Record<string, number> = {};
  for (const r of results) if (r.failure) failures[r.failure.replace(/[0-9a-f]{8,}/g, '#')] = (failures[r.failure.replace(/[0-9a-f]{8,}/g, '#')] ?? 0) + 1;
  const tiers: Record<string, number> = {};
  for (const r of results) for (const [k, v] of Object.entries(r.tiers)) tiers[k] = (tiers[k] ?? 0) + v;
  const steps = results.reduce((a, r) => a + r.submitted, 0);
  return {
    runs: n, campaignWins: won, campaignWinRate: pct(won, n), completed, failures,
    avgMinutes: n ? results.reduce((a, r) => a + r.elapsedMs, 0) / n / 60000 : 0,
    avgSteps: n ? steps / n : 0,
    tierShare: Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, pct(v, steps)])),
    usd: results.reduce((a, r) => a + r.usd, 0),
    perScenario, recordedSetsAvg: sets,
  };
}

export function printSummary(s: ReturnType<typeof summarize>) {
  console.log(`\n=== ${s.runs} runs | campaign wins ${s.campaignWins} (${s.campaignWinRate}) | completed ${s.completed} | avg ${s.avgMinutes.toFixed(1)} min | avg steps ${s.avgSteps.toFixed(0)} | $${s.usd.toFixed(3)}`);
  console.log('tiers', JSON.stringify(s.tierShare), 'failures', JSON.stringify(s.failures));
  for (const p of s.perScenario) {
    console.log(`  ${p.code}: played ${p.played} win ${p.winRate} res ${JSON.stringify(p.resolutions)} causes ${JSON.stringify(p.causes)} rounds ${p.avgRounds.toFixed(1)} ${p.avgSeconds.toFixed(0)}s defeats ${p.avgDefeats.toFixed(2)}`);
  }
  console.log('  recorded sets (avg size):', JSON.stringify(s.recordedSetsAvg));
}

function localBackend(url: string) {
  const base = new URL(url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.port === '3110') {
    throw new Error('Headless bench requires a loopback Arkham backend distinct from port 3110');
  }
  return base;
}

export async function main(argv = process.argv.slice(2), makeDecider?: (db: CardDb, dir: string) => Promise<BenchDecider>) {
  const { values } = parseArgs({ args: argv, options: {
    mode: { type: 'string', default: 'heuristic' },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '2' },
    difficulty: { type: 'string', default: 'Standard' },
    'seat-1': { type: 'string', default: 'zoey-samaras-64403' },
    'seat-2': { type: 'string', default: 'rex-murphy-64404' },
    'max-steps': { type: 'string', default: '2500' },
    'max-scenario-steps': { type: 'string', default: '1100' },
    'max-board-repeats': { type: 'string', default: '12' },
    'base-urls': { type: 'string' },
    capture: { type: 'string' },
    'max-seconds': { type: 'string', default: '5400' },
    label: { type: 'string', default: 'bench' },
    trace: { type: 'boolean', default: false },
    headless: { type: 'boolean', default: true },
    'max-usd': { type: 'string', default: '3' },
    'max-l2-share': { type: 'string', default: '0.3' },
    'low-priority-share': { type: 'string', default: '0.08' },
    'max-usd-per-scenario': { type: 'string' },
  } });
  const mode = values.mode as BenchMode;
  if (mode !== 'heuristic' && mode !== 'hybrid') throw new Error('--mode must be heuristic or hybrid');
  const difficulty = values.difficulty as 'Standard' | 'Hard';
  if (difficulty !== 'Standard' && difficulty !== 'Hard') throw new Error('--difficulty must be Standard or Hard');
  const runs = Number(values.runs);
  const concurrency = Math.min(4, Math.max(1, Number(values.concurrency)));
  const cfg = loadConfig();
  const bases = (values['base-urls'] ?? process.env.ARKHAM_BACKEND_URL ?? 'http://localhost:3080').split(',').map((u) => localBackend(u.trim()));
  const db = new CardDb({ cardsEnPath: cfg.cardsEnPath, cardsZhPath: cfg.cardsZhPath, localesEnDir: cfg.localesEnDir, localesZhDir: cfg.localesZhDir });
  const storage = fileURLToPath(new URL('../data', import.meta.url));
  const dir = path.join(storage, `bench-${values.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(dir, { recursive: true });
  const blackboards = new Map<string, SharedBlackboard>();
  const decider = mode === 'heuristic' ? heuristicDecider(db, blackboards)
    : makeDecider ? await makeDecider(db, dir)
      : (await import('./hybridDecider.js')).createHybridDecider(db, dir, {
        maxUsd: Number(values['max-usd']), maxL2Share: Number(values['max-l2-share']), lowPriorityShare: Number(values['low-priority-share']),
        perScenarioUsd: values['max-usd-per-scenario'] ? Number(values['max-usd-per-scenario']) : undefined,
      });
  console.log(`[bench] ${mode} x${runs} ${difficulty} concurrency ${concurrency} backends ${bases.map((b) => b.origin).join(',')} -> ${dir}`);
  const results: RunResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < runs) {
      const run = ++next;
      const r = await runCampaign({
        run, base: bases[(run - 1) % bases.length], db, mode, difficulty, presetIds: [values['seat-1']!, values['seat-2']!],
        maxSteps: Number(values['max-steps']), maxScenarioSteps: Number(values['max-scenario-steps']), maxBoardRepeats: Number(values['max-board-repeats']),
        capture: values.capture ? new RegExp(values.capture, 'i') : undefined,
        maxSeconds: Number(values['max-seconds']), dir, trace: values.trace!, decider,
      });
      results.push(r);
      console.log(`[bench] run ${run}: ${r.status} ${r.outcome ?? ''} ${r.scenarios.map((s) => `${s.code}:${s.resolution}/${s.cause}`).join(' ')} ` +
        `${(r.elapsedMs / 60000).toFixed(1)}min steps ${r.submitted}${r.failure ? ` FAIL ${r.failure}` : ''}`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  await decider.close?.();
  results.sort((a, b) => a.run - b.run);
  const summary = summarize(results);
  // Per-run deltas overlap under concurrency; the decider's ledger is the authoritative total.
  if (decider.spentUsd) summary.usd = decider.spentUsd();
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ args: values, summary, deciderStats: decider.stats?.(), results }, null, 2));
  if (decider.stats) console.log('[bench] decider', JSON.stringify(decider.stats()));
  printSummary(summary);
  return { dir, summary, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('[bench]', e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
