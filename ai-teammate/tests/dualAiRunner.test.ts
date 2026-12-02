import test from 'node:test';
import assert from 'node:assert/strict';
import { getPresetDeck } from '../src/data/presetDecks.js';
import { modelBill, planUpgrade, questionGuard } from '../src/dualAiRunner.js';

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
  const size = (slots: Record<string, number>) => Object.values(slots).reduce((a, b) => a + b, 0);
  assert.equal(size(later.deck.slots), size(daisy.slots));
  assert.equal(planUpgrade(getPresetDeck('roland-guardian').decklist, 1).spent, 0);
});

test('loop guard isolates questions and aborts before submitting a sixth repeat', () => {
  const guard = questionGuard();
  for (let i = 0; i < 5; i++) guard('seat 1: repeated question');
  guard('seat 2: repeated question');
  assert.throws(() => guard('seat 1: repeated question'), /Loop guard/);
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
