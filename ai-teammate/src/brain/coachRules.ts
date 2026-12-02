import type { CardDb } from '../data/cardDb.js';
import type { FormattedChoiceQuestion, QuestionCategory } from '../translator/choiceFormatter.js';
import { attackRisk, isInPlay } from '../translator/tacticalSignals.js';
import type { RawGame, RawInvestigator } from '../types/arkham.js';

export interface CoachHint {
  id: string;
  categories: readonly QuestionCategory[];
  text: string;
}

export function collectCoachHints(game: RawGame, investigator: RawInvestigator, db: CardDb): CoachHint[] {
  if (game.gameState.tag !== 'IsActive' || game.inSetup || !isInPlay(investigator)) return [];
  const risk = attackRisk(game, investigator, db, false);
  if (!risk?.lethal) return [];
  return [{
    id: 'enemy-phase-survival',
    categories: ['action_turn', 'fast_window', 'damage_horror', 'encounter_choice'],
    text: 'Current enemy-phase pressure can defeat you. Prioritize legal removal, evasion, cancellation, soak, or a teammate rescue over routine progress.',
  }];
}

export function formatCoachHints(hints: readonly CoachHint[], question: FormattedChoiceQuestion): string {
  const selected = hints.filter((hint) => hint.categories.includes(question.category));
  return selected.length
    ? `## Contextual Coach Advice (use only legal options)\n${selected.map(({ text }) => `- ${text}`).join('\n')}`
    : '';
}
