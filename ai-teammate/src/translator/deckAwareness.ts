import { normalizeCardCode, type CardDb, type CardEntry } from '../data/cardDb.js';
import type { ArkhamDBDecklist, RawCardContents, RawGame, RawInvestigator } from '../types/arkham.js';
import { unwrapCardContents } from './tacticalSignals.js';

type Counts = Map<string, number>;
type Category = 'Weapons' | 'Clue engines' | 'Allies/soak' | 'Economy' | 'Defense' | 'Skills' | 'Signatures' | 'Weaknesses' | 'Other';
const categories: Category[] = ['Weapons', 'Clue engines', 'Allies/soak', 'Economy', 'Defense', 'Skills', 'Signatures', 'Weaknesses', 'Other'];

function category(card: CardEntry | undefined, code: string): Category {
  const text = card?.text ?? '';
  if (code === '01000' || card?.subtype_code?.includes('weakness')) return 'Weaknesses';
  if (/\bWeapon\b/i.test(card?.traits ?? '') || /\bFight\./i.test(text) && /\bdamage\b/i.test(text)) return 'Weapons';
  if (card?.restrictions?.investigator) return 'Signatures';
  if (card?.type_code === 'skill') return 'Skills';
  if (/\b(?:investigat\w*|shroud)\b|\bdiscover\b[^.\n]*\bclue|\+\d+ \[intellect\]/i.test(text)) return 'Clue engines';
  if (/\b(?:cancel|heal|prevent)\b[^.\n]*\b(?:damage|horror|encounter|attack|revelation)\b|\bcancel (?:that|its|the)\b/i.test(text)) return 'Defense';
  if (/\bAlly\b/i.test(card?.traits ?? '') || (card?.health ?? 0) > 0 || (card?.sanity ?? 0) > 0) return 'Allies/soak';
  if (/\bgain\b[^.\n]*\bresource|\breduce\b[^.\n]*\bcost/i.test(text)) return 'Economy';
  return 'Other';
}

function counts(cards: Iterable<Pick<RawCardContents, 'id' | 'cardCode' | 'originalCardCode' | 'facedown'>>) {
  const seen = new Set<string>();
  const result: Counts = new Map();
  for (const card of cards) {
    if (card.facedown || seen.has(card.id)) continue;
    seen.add(card.id);
    const code = normalizeCardCode(card.originalCardCode || card.cardCode);
    if (code) result.set(code, (result.get(code) ?? 0) + 1);
  }
  return result;
}

function groups(entries: Counts, db: CardDb) {
  const sorted = [...entries].filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
  return categories.map((type) => ({
    type,
    entries: sorted.filter(([code]) => category(db.getCardEn(code), code) === type),
  }));
}

function names(entries: Array<[string, number]>, db: CardDb, withRules: boolean) {
  return entries.map(([code, n]) => {
    const name = code === '01000' ? 'Unidentified basic weakness' : db.getCardNameEn(code, code);
    const text = withRules && code !== '01000' ? db.getCardTextEn(code, false) : '';
    return `${name} x${n}${text ? ` (${text.replace(/\s+/g, ' ')})` : ''}`;
  }).join(', ');
}

export function deckAwareness(game: RawGame, inv: RawInvestigator, db: CardDb, selectedDeck?: ArkhamDBDecklist) {
  const campaign = game.campaign ?? game.mode?.These?.[0] ?? game.mode?.This;
  const campaignDeck = (campaign?.decks?.[inv.id] ?? []).map(unwrapCardContents);
  const inPlay = [...Object.values(game.assets), ...Object.values(game.events ?? {}), ...Object.values(game.skills ?? {})]
    .filter((card) => card.owner === inv.id || (card.owner == null && 'controller' in card && card.controller === inv.id));
  const seen = [...(inv.hand ?? []).map(unwrapCardContents), ...(inv.discard ?? []), ...inPlay];
  const rawDrawPile = inv.deck?.map(unwrapCardContents);
  const completePile = rawDrawPile && (inv.deckSize == null || rawDrawPile.length === inv.deckSize) ? rawDrawPile : undefined;
  const size = inv.deckSize ?? completePile?.length;
  const applicablePreset = selectedDeck && normalizeCardCode(selectedDeck.investigator_code) === normalizeCardCode(inv.cardCode);
  const knownList = Boolean(campaignDeck.length || applicablePreset);
  const full = campaignDeck.length ? counts(campaignDeck)
    : applicablePreset
      ? new Map(Object.entries(selectedDeck.slots).map(([code, n]) => [normalizeCardCode(code), n]))
      : counts([...seen, ...(completePile ?? [])]);
  const seenCounts = counts(seen);
  const remaining = completePile ? counts(completePile) : new Map([...full].map(([code, n]) => [
    code, Math.max(0, n - (seenCounts.get(code) ?? 0)),
  ]));
  // An unidentified random weakness is not revealed by the draw pile until it has been seen.
  if (!knownList || full.has('01000')) {
    for (const [code, n] of remaining) {
      if (code !== '01000' && db.getCardEn(code)?.subtype_code === 'basicweakness' &&
          (!knownList || !full.has(code)) && !seenCounts.has(code)) {
        remaining.delete(code);
        remaining.set('01000', (remaining.get('01000') ?? 0) + n);
        if (!knownList) {
          full.delete(code);
          full.set('01000', (full.get('01000') ?? 0) + n);
        }
      }
    }
    if (!completePile && [...seenCounts].some(([code]) => db.getCardEn(code)?.subtype_code === 'basicweakness' && !full.has(code))) {
      remaining.delete('01000');
    }
  }
  const fullLines = groups(full, db).filter(({ entries }) => entries.length)
    .map(({ type, entries }) => `${type}: ${names(entries, db, true)}`);
  const tracked = [...remaining.values()].reduce((a, b) => a + b, 0);
  const showExact = Boolean(completePile && size === tracked);
  const remainingLines = groups(remaining, db).filter(({ type }) => !['Skills', 'Other', 'Signatures'].includes(type))
    .map(({ type, entries }) => {
      const n = entries.reduce((sum, [, count]) => sum + count, 0);
      const probability = type === 'Weapons' && size && tracked === size ? `; about ${Math.round(n / size * 100)}% per draw` : '';
      return `${type} ${n}${entries.length ? ` (${names(entries, db, false)}${probability})` : ''}`;
    });
  return {
    full: fullLines.length ? `## Own unordered deck (${knownList ? 'known decklist' : 'visible/reconstructed cards only'})\n${fullLines.join('\n')}` : '',
    remaining: size === 0 ? 'Draw pile empty' : !tracked && !showExact && !knownList ? ''
      : `Own draw pile (${size ?? '?'} cards; ${showExact ? 'unordered counts' : 'estimate; unknown cards may remain'}): ${remainingLines.join(' | ')}`,
  };
}
