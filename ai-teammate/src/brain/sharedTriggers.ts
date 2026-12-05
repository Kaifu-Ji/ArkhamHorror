import type { FormattedChoiceQuestion, FormattedQuestion } from '../translator/choiceFormatter.js';
import type { RawGame } from '../types/arkham.js';

/** Who the AI is seated with: live sessions are always 'human'; the dual-AI runner and the bench are 'ai'. */
export type PartnerKind = 'human' | 'ai';

export const HUMAN_PARTNER_BOUNDARY_EN =
  'You are playing with a human partner who controls shared triggers (advancing Acts, story dialogs, turn order, campaign steps); ' +
  'focus on playing your own investigator, gathering clues, positioning, and following human directives.';

const SHARED_CATEGORIES = new Set(['story_read', 'campaign_continue', 'turn_order']);

/** True when an active human order explicitly authorizes the AI to advance the scenario / spend clues on the act. */
export function humanAuthorizedAdvance(directives: string[]) {
  return directives.some((d) => !/\b(?:DO NOT|DON'T|MUST NOT|NEVER)\b[^.;]*\b(?:advance|act|objective|clues?)\b/i.test(d) &&
    /\b(?:advance|progress)\b[^.;]*\b(?:act|scenario|objective)\b|\bspend\b[^.;]*\bclues?\b|\b(?:trigger|use)\b[^.;]*\b(?:act|objective)\b/i.test(d));
}

export type SharedTriggerDecision =
  | { action: 'route'; question: FormattedQuestion; requireConfirm?: string }
  | { action: 'wait'; reason: string };

/**
 * Human-table etiquette. Shared triggers belong to the human: act objectives are hidden from the AI unless they are the
 * only legal option or the human ordered it; shared story/turn-order/campaign prompts are left for the human when they
 * also have a prompt, and require the human's confirmation when only the AI was asked (single-option story text is
 * confirmed to avoid a deadlock).
 */
export function applySharedTriggerPolicy(
  partnerKind: PartnerKind, question: FormattedQuestion, game: RawGame, playerId: string, directives: string[],
): SharedTriggerDecision {
  if (partnerKind !== 'human' || question.kind !== 'choice') return { action: 'route', question };
  let q: FormattedChoiceQuestion = question;
  if (q.options.length > 1 && q.options.some((o) => o.isActObjective) && !humanAuthorizedAdvance(directives)) {
    const kept = q.options.filter((o) => !o.isActObjective);
    if (kept.length) q = { ...q, options: kept };
  }
  if (!SHARED_CATEGORIES.has(q.category)) return { action: 'route', question: q };
  const humanAlsoAsked = Object.entries(game.question ?? {}).some(([pid, raw]) => pid !== playerId && raw);
  if (humanAlsoAsked) return { action: 'wait', reason: `shared ${q.category} prompt is open for the human teammate` };
  if (q.category === 'story_read' && q.options.length <= 1) return { action: 'route', question: q };
  return { action: 'route', question: q, requireConfirm: `shared ${q.category} decision needs the human's confirmation` };
}
