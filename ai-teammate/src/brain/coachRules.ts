import { normalizeCardCode, type CardDb } from '../data/cardDb.js';
import { tokenCount } from '../translator/tokens.js';
import type { FormattedChoiceQuestion, QuestionCategory } from '../translator/choiceFormatter.js';
import type { RawEnemy, RawGame, RawInvestigator, RawScenario } from '../types/arkham.js';

interface CoachContext {
  game: RawGame;
  scenarioCode: string;
  investigator: RawInvestigator;
  db: CardDb;
  ownActionWindow: boolean;
}

interface CoachRule {
  id: string;
  categories: readonly QuestionCategory[];
  requiresProvokingAction?: boolean;
  advice(context: CoachContext): string | null;
}

export type CoachHint = Pick<CoachRule, 'id' | 'categories' | 'requiresProvokingAction'> & {
  text: string;
};

function isInPlay(investigator: RawInvestigator): boolean {
  return !investigator.defeated && !investigator.resigned && !investigator.eliminated;
}

function hasModifier(modifiers: unknown[] | undefined, ...tags: string[]): boolean {
  return Boolean(modifiers?.some((modifier) => {
    if (!modifier || typeof modifier !== 'object') return false;
    const type = 'type' in modifier ? modifier.type : modifier;
    return type && typeof type === 'object' && 'tag' in type && tags.some((tag) => tag === type.tag);
  }));
}

function remainingSanity(investigator: RawInvestigator): number {
  // The wire exposes base sanity, not the engine's total when these modifiers apply.
  if (hasModifier(investigator.modifiers, 'SanityModifier') || investigator.form?.tag === 'TransfiguredForm') return NaN;
  return investigator.sanity - tokenCount(investigator.tokens, 'Horror');
}

function isLowSanity(investigator: RawInvestigator): boolean {
  const sanity = remainingSanity(investigator);
  return isInPlay(investigator) && sanity > 0 && sanity <= 2;
}

function isEngaged(enemy: RawEnemy, investigator: RawInvestigator): boolean {
  if (enemy.engagedInvestigators) return enemy.engagedInvestigators.includes(investigator.id);
  if (investigator.engagedEnemies) return investigator.engagedEnemies.includes(enemy.id);
  return enemy.placement?.tag === 'InThreatArea' && enemy.placement.contents === investigator.id;
}

const COACH_RULES: readonly CoachRule[] = [
  {
    id: 'fatal-attack-of-opportunity',
    categories: ['action_turn', 'fast_window'],
    requiresProvokingAction: true,
    advice({ game, investigator, db, ownActionWindow }) {
      if (!ownActionWindow || investigator.form?.tag === 'TransfiguredForm' || hasModifier(investigator.modifiers,
        'IgnoreAttacksOfOpportunity', 'MayIgnoreAttacksOfOpportunity', 'MayIgnoreAttacksOfOpportunityOf',
        'ActionDoesNotCauseAttacksOfOpportunity',
        'HealthModifier', 'HealthModifierWithMin', 'SanityModifier', 'DamageTaken', 'DamageTakenFrom',
        'HorrorTaken', 'MaxDamageTaken', 'CannotBeDamaged',
      )) return null;

      const health = investigator.health - tokenCount(investigator.tokens, 'Damage');
      const sanity = remainingSanity(investigator);
      if (!(health > 0 && sanity > 0)) return null;

      for (const enemy of Object.values(game.enemies)) {
        if (enemy.exhausted !== false || enemy.defeated || enemy.flipped || !isEngaged(enemy, investigator)) continue;
        if (hasModifier(enemy.modifiers, 'CannotMakeAttacksOfOpportunity', 'CannotAttack', 'DamageDealt', 'HorrorDealt', 'NoDamageDealt')) continue;
        const card = db.getCardEn(enemy.cardCode);
        const damage = enemy.healthDamage ?? card?.enemy_damage;
        const horror = enemy.sanityDamage ?? card?.enemy_horror;
        const hit = typeof damage === 'number' && damage >= health
          ? `${damage} damage vs ${health} health`
          : typeof horror === 'number' && horror >= sanity
            ? `${horror} horror vs ${sanity} sanity`
            : null;
        if (hit) {
          return `A basic draw/resource action provokes ${db.getCardNameEn(enemy.cardCode)} (${hit}); that can defeat you without soak or cancellation. Fight or evade first if legal.`;
        }
      }
      return null;
    },
  },
  {
    id: 'gathering-agenda-one-horror',
    categories: ['action_turn'],
    advice({ game, scenarioCode, db, ownActionWindow }) {
      if (scenarioCode !== '01104' || !ownActionWindow || game.totalDoom == null || !game.leadInvestigatorId) return null;
      const lead = game.investigators[game.leadInvestigatorId];
      if (!lead || !isLowSanity(lead)) return null;
      const agenda = Object.values(game.agendas).find((card) =>
        normalizeCardCode(card.id) === '01105' && !card.flipped &&
        (card.sequence?.agendaSequenceSide ?? card.sequence?.side) === 'A',
      );
      if (!agenda) return null;
      const threshold = agenda.modifiedDoomThreshold ?? agenda.printedDoomThreshold ?? 3;
      if (game.totalDoom < threshold - 1) return null;
      return `Agenda 1 is close to advancing; its 2 horror could defeat lead investigator ${db.getCardNameEn(lead.cardCode, lead.name?.title)}. Prepare horror soak or favor the discard option if offered.`;
    },
  },
  {
    id: 'gathering-act-two-prep',
    categories: ['action_turn'],
    advice({ game, scenarioCode, db, ownActionWindow }) {
      if (scenarioCode !== '01104' || !ownActionWindow) return null;
      const barrier = Object.values(game.acts).find((card) => normalizeCardCode(card.id) === '01109');
      const sequence = barrier?.sequence;
      const side = Array.isArray(sequence) ? sequence[1] : sequence && ('contents' in sequence ? sequence.contents[1] : sequence.side);
      if (side !== 'A' || Object.values(game.enemies).some((enemy) => normalizeCardCode(enemy.cardCode) === '01116')) return null;
      const required = 3 * (game.playerCount ?? Object.keys(game.investigators).length);
      const objective = `The Barrier advances only at round end: investigators in the Hallway must hold ${required} clues total (3 per player). If short, collect clues in the Attic or Cellar and return; do not wait in the Hallway.`;

      const teamAssets = Object.values(game.investigators).filter(isInPlay).flatMap((investigator) =>
        (investigator.assets ?? []).flatMap((id) => {
          const asset = game.assets[id];
          return asset && !asset.flipped ? [asset] : [];
        }),
      );
      const hasWeapon = teamAssets.some((asset) =>
        /\bWeapon\b/i.test(db.getCardEn(asset.cardCode)?.traits ?? ''),
      );
      const hasSoakAlly = teamAssets.some((asset) => {
        const card = db.getCardEn(asset.cardCode);
        const sanity = asset.modifiedSanity ?? asset.sanity ?? card?.sanity ?? 0;
        return (asset.slots?.includes('AllySlot') || /\bAlly\b/i.test(card?.traits ?? '')) &&
          sanity > tokenCount(asset.tokens, 'Horror');
      });
      if (hasWeapon && hasSoakAlly) return objective;
      const setup = hasWeapon ? 'an ally with horror soak' : hasSoakAlly ? 'a damage-dealing weapon' : 'a damage-dealing weapon and an ally with horror soak';
      return `${objective} The Barrier (Act 2) brings out the Ghoul Priest. If safe and affordable, get ${setup} in play before advancing.`;
    },
  },
  {
    id: 'gathering-defeat-ghoul-priest',
    categories: ['action_turn', 'skill_commit'],
    advice({ game, scenarioCode }) {
      if (scenarioCode !== '01104' || !Object.values(game.enemies).some((e) =>
        normalizeCardCode(e.cardCode) === '01116' && !e.defeated)) return null;
      return 'Defeating the Ghoul Priest is the objective. The fighter should engage it off the cluever and use +damage attacks; the cluever can recruit Lita or commit combat icons instead of taking low-odds basic attacks.';
    },
  },
  {
    id: 'midnight-masks-cultist-clock',
    categories: ['action_turn'],
    advice({ scenarioCode, ownActionWindow }) {
      return scenarioCode === '01120' && ownActionWindow
        ? 'Gather clues early. Spend an action and 2 clues per player as a group to draw a cultist. Pursue each cultist by its printed parley or combat condition; prioritize reachable targets. Check doom against the remaining turn budget and resign before the final agenda if no more cultists are safely reachable.'
        : null;
    },
  },
  {
    id: 'devourer-below-ritual-clock',
    categories: ['action_turn'],
    advice({ scenarioCode, ownActionWindow }) {
      return scenarioCode === '01142' && ownActionWindow
        ? 'Rush 3 clues per player in Arkham Woods to open the Ritual Site. Save actions, clues and skill commits for disrupting the ritual at the site; the fighter clears enemies off the cluever. If the Ancient One is already in play, switch to coordinated high-damage attacks instead of collecting idle clues.'
        : null;
    },
  },
  {
    id: 'hunting-nightgaunt-evade',
    categories: ['action_turn', 'skill_commit'],
    advice({ game, investigator, ownActionWindow }) {
      const test = game.skillTest;
      const nightgaunt = Object.values(game.enemies).find((enemy) =>
        normalizeCardCode(enemy.cardCode) === '01172' && !enemy.defeated && !enemy.flipped &&
        ((ownActionWindow && enemy.exhausted === false && isEngaged(enemy, investigator) &&
          !hasModifier(enemy.modifiers, 'CannotBeEvaded')) ||
          (test?.investigator === investigator.id && test.action?.toLowerCase() === 'evade' &&
            test.target?.tag === 'EnemyTarget' && test.target.contents === enemy.id)),
      );
      return nightgaunt
        ? 'Hunting Nightgaunt doubles negative chaos-token modifiers on evasion tests. Evade only with enough skill margin or commits; do not trust its low printed evade.'
        : null;
    },
  },
  {
    id: 'low-sanity',
    categories: ['action_turn', 'damage_horror', 'encounter_choice'],
    advice({ investigator, db }) {
      if (!isLowSanity(investigator)) return null;
      return `${db.getCardNameEn(investigator.cardCode, investigator.name?.title)} has ${remainingSanity(investigator)} sanity left. Keep horror soak available and avoid optional horror or risky horror-inflicting tests.`;
    },
  },
];

export function collectCoachHints(game: RawGame, scenario: RawScenario, investigator: RawInvestigator, db: CardDb): CoachHint[] {
  if (game.gameState.tag !== 'IsActive' || game.inSetup || scenario.started === false || !isInPlay(investigator) ||
      !['MythosPhase', 'InvestigationPhase', 'EnemyPhase', 'UpkeepPhase'].includes(game.phase)) return [];

  const context: CoachContext = {
    game,
    scenarioCode: normalizeCardCode(scenario.id),
    investigator,
    db,
    ownActionWindow: game.phase === 'InvestigationPhase' && !game.skillTest && !game.inAction && !investigator.endedTurn &&
      (game.turnPlayerInvestigatorId ?? game.activeInvestigatorId) === investigator.id,
  };
  return COACH_RULES.flatMap(({ advice, ...rule }) => {
    const text = advice(context);
    return text ? [{ ...rule, text }] : [];
  });
}

export function formatCoachHints(hints: readonly CoachHint[], question: FormattedChoiceQuestion): string {
  const selected = hints
    .filter((hint) => hint.categories.includes(question.category) &&
      (!hint.requiresProvokingAction || question.options.some((option) => option.basicProvokingAction)))
    .slice(0, 3);
  return selected.length > 0
    ? `## Contextual Coach Advice (advisory; use only legal options)\n${selected.map(({ text }) => `- ${text}`).join('\n')}`
    : '';
}
