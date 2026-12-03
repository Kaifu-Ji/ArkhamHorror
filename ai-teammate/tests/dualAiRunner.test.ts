import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claimRunner, openCampaignBudget, readEvents } from '../src/dualAiPersistence.js';
import { getPresetDeck, planUpgrade } from '../src/data/presetDecks.js';
import { DUAL_AI_PRESET_IDS, hasCampaignUpgrade, modelBill, planCampaignUpgrade, questionGuard } from '../src/dualAiRunner.js';

test('guided presets buy Permanents once without shrinking the 30-card main deck', () => {
  const zoey = getPresetDeck('zoey-samaras-64403').decklist;
  const rex = getPresetDeck('rex-murphy-64404').decklist;
  const count = (deck: typeof rex) => Object.values(deck.slots).reduce((a, b) => a + b, 0);
  assert.equal(count(zoey), 33);
  assert.equal(count(rex), 33);
  const zoeyUpgraded = planUpgrade(zoey, 11);
  assert.equal(zoeyUpgraded.deck.slots['02158'], 1);
  assert.equal(count(zoeyUpgraded.deck), count(zoey) + 1);
  assert.equal(planUpgrade(zoeyUpgraded.deck, 100).deck.slots['02158'], 1);
  assert.equal(planUpgrade(rex, 4).spent, 0);
  const rexUpgraded = planUpgrade(rex, 5);
  assert.equal(rexUpgraded.spent, 5);
  assert.equal(rexUpgraded.deck.slots['02187'], 1);
  assert.equal(rexUpgraded.deck.slots['60211'], undefined);
  assert.equal(rexUpgraded.deck.slots['02108'], 2);
  assert.equal(count(rexUpgraded.deck), count(rex) + 1);
  assert.equal(planUpgrade({ ...zoey, id: 'custom-zoey' }, 100).spent, 0);
});
import type { RawInvestigator } from '../src/types/arkham.js';

test('upgrades spend within the budget and replace cards without exceeding copy limits', () => {
  const daisy = getPresetDeck('daisy-seeker').decklist;
  const first = planUpgrade(daisy, 3);
  assert.equal(first.spent, 3);
  assert.deepEqual(first.added, ['02150', '01040']);
  assert.equal(daisy.slots['01039'], 2);
  const later = planUpgrade(first.deck, 15);
  assert.equal(later.deck.slots['02150'], 2);
  assert.equal(later.deck.slots['01040'], 2);
  assert.equal(later.deck.slots['02108'], 2);
  assert.equal(later.deck.slots['03270'], 2);
  const size = (slots: Record<string, number>) => Object.values(slots).reduce((a, b) => a + b, 0);
  assert.equal(size(later.deck.slots), size(daisy.slots));
  assert.equal(planUpgrade(getPresetDeck('roland-guardian').decklist, 1).spent, 0);
});

test('Zoey and Daisy have non-conflicting 0 XP lists and 12 XP routes', () => {
  const [zoey, daisy] = DUAL_AI_PRESET_IDS.map(getPresetDeck);
  assert.deepEqual([zoey.investigatorCode, daisy.investigatorCode], ['02001', '01002']);
  for (const fighter of [zoey, getPresetDeck('roland-guardian')]) {
    assert.equal(fighter.decklist.slots['01033'], undefined);
  }
  assert.equal(daisy.decklist.slots['01033'], 2);
  for (const preset of [zoey, daisy]) {
    const base = preset.decklist;
    assert.equal(planUpgrade(base, 0).spent, 0);
    const cap = planUpgrade(base, 12);
    assert.equal(cap.spent, 12);
    assert.equal(planUpgrade(cap.deck, 100).spent, 0);
    const signatures = preset === zoey ? ['02006', '02007'] : ['01008', '01009'];
    for (const code of [...signatures, '01000']) assert.equal(cap.deck.slots[code], 1);
  }
});

test('runner carries forward its own unspent XP when the engine reports it as spent', () => {
  const zoey = { playerId: 'zoey', deck: getPresetDeck('zoey-guardian').decklist, xpSpent: 0 };
  const daisy = { playerId: 'daisy', deck: getPresetDeck('daisy-seeker').decklist, xpSpent: 0 };
  const inv: RawInvestigator = { id: 'c02001', playerId: 'zoey', cardCode: '02001', xp: 3, spentXp: 0 };
  const first = planCampaignUpgrade(zoey, inv);
  assert.equal(first.spent, 2);
  const after = { ...zoey, deck: first.deck, xpSpent: first.spent };

  // A no-purchase prompt is possible when the other seat can upgrade instead.
  const carried = { ...inv, spentXp: 3 };
  assert.equal(planCampaignUpgrade(after, carried).availableXp, 1);
  assert.equal(hasCampaignUpgrade([after, daisy], [carried]), false);
  const daisyInv: RawInvestigator = { id: 'c01002', playerId: 'daisy', cardCode: '01002', xp: 1 };
  assert.equal(hasCampaignUpgrade([after, daisy], [carried, daisyInv]), true);
  assert.equal(planCampaignUpgrade(after, carried).spent, 0);

  const next = { ...carried, xp: 4, spentXp: 4 };
  assert.equal(hasCampaignUpgrade([after, daisy], [next]), true);
  assert.equal(hasCampaignUpgrade([after, daisy], [{ ...next, eliminated: true }]), false);
  const second = planCampaignUpgrade(after, next);
  assert.equal(second.availableXp, 2);
  assert.deepEqual(second.added, ['01028']);
  assert.equal(second.deck.slots['01028'], 2);
  assert.equal(hasCampaignUpgrade([{ ...after, deck: second.deck, xpSpent: first.spent + second.spent }], [next]), false);
});

test('loop guard isolates questions and aborts before submitting a sixth repeat', () => {
  const visits: [string, number][] = [];
  const guard = questionGuard(5, visits);
  for (let i = 0; i < 5; i++) guard('seat 1: repeated question');
  guard('seat 2: repeated question');
  assert.throws(() => questionGuard(5, JSON.parse(JSON.stringify(visits)))('seat 1: repeated question'), /Loop guard/);
});

test('a crashed reservation still counts against later campaigns and its own resume', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dual-ai-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'budget.json');
  const first = openCampaignBudget(file, 0.01);
  first.startRun('one', 5, 0);
  first.reserve(3000)(2000);
  first.reserve(5000);
  const resumed = openCampaignBudget(file, 0.01);
  resumed.startRun('one', 5, 0);
  assert.deepEqual(resumed.totals, { authorizedUsd: 0.002, uncertainUsd: 0.005, capUsd: 0.01, runs: 1, retiredRuns: 0 });
  assert.throws(() => resumed.startRun('two', 5, 0.003001), /budget cap/i);
  assert.throws(() => resumed.reserve(3001), /budget cap/i);
  for (const id of ['two', 'three', 'four', 'five']) resumed.startRun(id, 5, 0);
  assert.throws(() => resumed.startRun('six', 5, 0), /start cap/);
  assert.throws(() => openCampaignBudget(file, 10), /Invalid budget/);
  assert.throws(() => resumed.retireRun('absent', 'game-absent'), /already belong/);
  resumed.retireRun('one', 'game-one');
  resumed.retireRun('two', 'game-two');
  assert.throws(() => resumed.retireRun('three', 'game-three'), /allowance exhausted/);
  const withReplacements = openCampaignBudget(file, 0.01);
  assert.throws(() => withReplacements.startRun('one', 5, 0), /cannot resume/);
  assert.throws(() => withReplacements.startRun('six', 5, 0.004), /budget cap/i);
  withReplacements.startRun('six', 5, 0.003);
  withReplacements.startRun('seven', 5, 0);
  assert.throws(() => withReplacements.startRun('eight', 5, 0), /start cap/);
  assert.deepEqual(withReplacements.totals, { authorizedUsd: 0.002, uncertainUsd: 0.005, capUsd: 0.01, runs: 7, retiredRuns: 2 });
});

test('a run refuses a second owner and restores only complete event records', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dual-ai-journal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'events.jsonl');
  const release = claimRunner(file);
  assert.throws(() => claimRunner(file), /EEXIST/);
  release();
  claimRunner(file)();
  writeFileSync(file, '{"type":"decision"}\n{"type":');
  assert.deepEqual(readEvents(file), [{ type: 'decision' }]);
});

test('billing charges each model separately, discounts cache, and flags missing usage', () => {
  const bill = modelBill([
    { seat: 1, scenario: '01104', tier: 'L1', ms: 100, usage: { inputTokens: 1000, outputTokens: 3 } },
    { seat: 1, scenario: '01104', tier: 'L2', ms: 200, usage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 200 } },
    { seat: 2, scenario: '01104', tier: 'L2', ms: 400, usage: null, error: 'timed out' },
  ]);
  assert.ok(Math.abs(bill.L1.usd - 0.000042) < 1e-12);
  assert.ok(Math.abs(bill.L2.usd - 0.00162) < 1e-12);
  assert.equal(bill.L2.cached, 400);
  assert.equal(bill.L2.missingUsage, 1);
  assert.equal(bill.L2.p95, 400);
});
