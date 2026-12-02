import test from 'node:test';
import assert from 'node:assert/strict';
import { planUpgrade, PRESET_DECKS, type PresetDeck } from '../src/data/presetDecks.js';

function reachableDecks(preset: PresetDeck) {
  const decks = [preset.decklist];
  const key = (deck: PresetDeck['decklist']) => JSON.stringify(Object.entries(deck.slots).sort());
  const seen = new Set([key(preset.decklist)]);
  const maxXp = (preset.upgrades ?? []).reduce((total, [, , xp]) => total + 2 * xp, 0);
  for (const deck of decks) {
    for (let xp = 1; xp <= maxXp; xp++) {
      const { deck: variant } = planUpgrade(deck, xp);
      const variantKey = key(variant);
      if (!seen.has(variantKey)) {
        seen.add(variantKey);
        decks.push(variant);
      }
    }
  }
  return decks;
}

test('local engine validates all base decks and reachable upgrades', {
  skip: process.env.ARKHAM_VALIDATE_PRESET_DECKS !== '1',
}, async (t) => {
  const api = 'http://localhost:3080/api/v1';
  const { AI_BOT_EMAIL: email, AI_BOT_PASSWORD: password } = process.env;
  assert.ok(email && password, 'Set credentials for an existing local bot account');
  const headers = { 'Content-Type': 'application/json' };
  const login = await fetch(`${api}/authenticate`, {
    method: 'POST', headers, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(10_000),
  });
  assert.ok(login.ok, `Existing local bot login returned HTTP ${login.status}; no account was registered`);
  const { token } = await login.json() as { token?: string };
  assert.ok(token, 'Existing local bot login did not return a token');
  for (const preset of PRESET_DECKS) {
    const decks = reachableDecks(preset);
    for (const [index, deck] of decks.entries()) {
      const res = await fetch(`${api}/arkham/decks/validate`, {
        method: 'POST', headers: { ...headers, Authorization: `Token ${token}` },
        body: JSON.stringify(deck), signal: AbortSignal.timeout(10_000),
      });
      assert.ok(res.ok, `${preset.id} variant ${index}, HTTP ${res.status}: ${await res.text()}`);
    }
    t.diagnostic(`${preset.id}: 1 base + ${decks.length - 1} upgrade variants`);
  }
});
