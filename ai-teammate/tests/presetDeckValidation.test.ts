import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planUpgrade, PRESET_DECKS, type PresetDeck } from '../src/data/presetDecks.js';

function reachableDecks(preset: PresetDeck) {
  const decks = [preset.decklist];
  const key = (deck: PresetDeck['decklist']) => JSON.stringify(Object.entries(deck.slots).sort());
  const seen = new Set([key(preset.decklist)]);
  const maxXp = (preset.upgrades ?? []).reduce((total, step) => total + (
    'together' in step ? step.together.reduce((sum, purchase) => sum + purchase[2], 0) : (step[3] ?? 2) * step[2]
  ), 0);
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

test('guided deck variants preserve main-deck size and do not share unique cards', () => {
  type PrintedCard = {
    code: string; real_name?: string; name: string; permanent?: boolean; is_unique?: boolean;
    faction_code?: string; faction2_code?: string; deck_limit?: number; xp?: number; real_traits?: string;
  };
  const loadCards = (lang: string): Map<string, PrintedCard> => new Map(
    (JSON.parse(readFileSync(new URL(`../../frontend/public/cards_${lang}.json`, import.meta.url), 'utf8')) as PrintedCard[])
      .map((card) => [card.code, card]),
  );
  const en = loadCards('en');
  const zh = loadCards('zh-cn');
  const uniqueTitles = PRESET_DECKS.filter((preset) => preset.pilotingGuideEn).map((preset) => {
    const rex = preset.investigatorCode === '02002';
    const signatures = rex ? ['02008', '02009'] : ['02006', '02007'];
    const uniques = new Set<string>();
    for (const deck of reachableDecks(preset)) {
      const byTitle = new Map<string, number>();
      let mainDeckSize = 0, offClass = 0;
      for (const [code, n] of Object.entries(deck.slots)) {
        const card = en.get(code);
        assert.ok(card && zh.has(code), `card ${code} missing from a catalog`);
        if (code === '01000' || signatures.includes(code)) continue;
        const title = card.real_name ?? card.name;
        const count = (byTitle.get(title) ?? 0) + n;
        byTitle.set(title, count);
        assert.ok(count <= (card.deck_limit ?? 2), `${preset.id} copy limit for ${title}`);
        if (card.is_unique) uniques.add(title);
        if (!card.permanent) mainDeckSize += n;
        if (!['neutral', rex ? 'seeker' : 'guardian'].some((faction) =>
          [card.faction_code, card.faction2_code].includes(faction))) {
          assert.equal(card.xp, 0, `${preset.id} off-class XP for ${title}`);
          offClass += n;
        }
        if (rex) assert.doesNotMatch(card.real_traits ?? '', /\bFortune\b/i);
      }
      assert.equal(mainDeckSize, 30, preset.id);
      assert.ok(offClass <= 5, `${preset.id} splash limit`);
    }
    return { id: preset.id, investigator: preset.investigatorCode, uniques };
  });
  assert.ok(uniqueTitles.some(({ id }) => id === 'rex-murphy-pro'));
  // Only presets for different investigators can sit at the same table, so only they must not share unique cards.
  for (const a of uniqueTitles) {
    for (const b of uniqueTitles) {
      if (a.investigator >= b.investigator) continue;
      assert.deepEqual([...a.uniques].filter((title) => b.uniques.has(title)), [], `${a.id} vs ${b.id}`);
    }
  }
});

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

test('rex-murphy-pro: exact Rex deckbuilding at base and along every upgrade budget', () => {
  type Card = { code: string; type_code?: string; faction_code?: string; faction2_code?: string; xp?: number; real_traits?: string; traits?: string; permanent?: boolean };
  const cards = new Map((JSON.parse(readFileSync(new URL('../../frontend/public/cards_en.json', import.meta.url), 'utf8')) as Card[]).map((c) => [c.code, c]));
  const preset = PRESET_DECKS.find((p) => p.id === 'rex-murphy-pro')!;
  assert.equal(preset.investigatorCode, '02002');
  assert.match(preset.pilotingGuideEn ?? '', /Grim Memoir[\s\S]*Crack the Case[\s\S]*Deny Existence[\s\S]*"I've got a plan!"/);
  assert.ok(!/[\u3400-\u9fff]/.test(preset.pilotingGuideEn ?? ''), 'piloting guide is English-only');
  const tally = (slots: Record<string, number>) => {
    let main = 0, fixed = 0, offClass = 0, fortune = 0;
    for (const [code, n] of Object.entries(slots)) {
      const card = cards.get(code);
      assert.ok(card, `card ${code} exists in cards_en.json`);
      if (['01000', '02008', '02009'].includes(code)) { fixed += n; continue; }
      if (/\bFortune\b/i.test(card.real_traits ?? card.traits ?? '')) fortune += n;
      if (!card.permanent) main += n;
      if (![card.faction_code, card.faction2_code].some((f) => f === 'seeker' || f === 'neutral')) {
        assert.equal(card.xp ?? 0, 0, `off-class ${code} must be level 0`);
        offClass += n;
      }
    }
    return { main, fixed, offClass, fortune };
  };
  assert.deepEqual(tally(preset.decklist.slots), { main: 30, fixed: 3, offClass: 5, fortune: 0 });
  let previous = -1;
  for (let xp = 0; xp <= 30; xp++) {
    const { deck, spent, added } = planUpgrade(preset.decklist, xp);
    assert.ok(spent <= xp && spent >= previous, `xp ${xp}: spent ${spent}`);
    previous = spent;
    const t = tally(deck.slots);
    assert.deepEqual([t.main, t.fixed, t.fortune], [30, 3, 0], `xp ${xp}`);
    assert.ok(t.offClass <= 5);
    assert.ok(added.every((code) => cards.has(code)));
  }
  const full = planUpgrade(preset.decklist, 30);
  assert.equal(full.spent, 23);
  for (const code of ['02187', '02108', '02150', '01040', '02158', '60228', '05027', '03232']) assert.ok(full.deck.slots[code], `upgrade ${code} reached`);
  assert.equal(full.deck.slots['60211'], undefined);
  assert.equal(full.deck.slots['01037'], undefined);
});
