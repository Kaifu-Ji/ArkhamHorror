import type { AnswerPayload } from '../types/arkham.js';
import {
  computeValidAmountsFallback,
  type FormattedQuestion,
} from '../translator/choiceFormatter.js';

export interface L0Decision {
  answerPayload: AnswerPayload;
  selectedLabelZh: string;
  reasoningZh: string;
}

/**
 * L0 Deterministic Rule Layer (0ms, zero API cost):
 * Handles trivial single-choice prompts, empty/no-op fast or reaction windows,
 * single-option skill-test confirmations, and fixed-bound amount allocations.
 */
export function evaluateL0Rule(question: FormattedQuestion): L0Decision | null {
  if (question.kind === 'unsupported' || question.kind === 'deck') {
    return null;
  }

  // Resolve only when the bounds and the engine target prove a unique allocation.
  if (question.kind !== 'choice') {
    const min = question.slots.reduce((sum, s) => sum + s.minBound, 0);
    const max = question.slots.reduce((sum, s) => sum + s.maxBound, 0);
    const target = question.target;
    const unique = min === max || target?.tag === 'TotalAmountTarget' && (target.contents === min || target.contents === max) ||
      target?.tag === 'MaxAmountTarget' && target.contents === min || target?.tag === 'MinAmountTarget' && target.contents === max;
    if (unique && question.slots.length > 0) {
      const amounts = computeValidAmountsFallback(question.slots, question.target);
      if (amounts) {
        return {
          answerPayload: question.buildAnswer(amounts),
          selectedLabelZh: '按唯一合法数量自动确认',
          reasoningZh: 'L0 规则直通：数量上下限和目标合计只允许一个合法分配。',
        };
      }
    }
    return null;
  }

  const opts = question.options;
  if (opts.length === 0) return null;

  // 1. Single valid option (e.g., Continue / Apply Results / single story confirm / mandatory target)
  if (opts.length === 1) {
    const only = opts[0];
    return {
      answerPayload: question.buildAnswer(only.answerIndex),
      selectedLabelZh: only.labelZh,
      reasoningZh: `L0 规则直通：当前仅有一个合法选项「${only.labelZh}」，直接确认。`,
    };
  }

  // 2. Empty/no-op fast or reaction window where EVERY option is pass/skip/done
  if (
    (question.isPlayerWindow ||
      question.isWindow ||
      question.category === 'fast_window' ||
      question.category === 'reaction_window') &&
    opts.every((o) => o.kind === 'pass')
  ) {
    const passOpt = opts.find((o) => o.rawTag === 'SkipTriggersButton') ?? opts[0];
    return {
      answerPayload: question.buildAnswer(passOpt.answerIndex),
      selectedLabelZh: passOpt.labelZh,
      reasoningZh: 'L0 规则直通：快速/反应窗口无可触发卡牌或能力，自动跳过。',
    };
  }

  // 3. Never bypass an unrecognized or meaningful option in a commit window.
  if (
    question.category === 'skill_commit' &&
    opts.every((o) => o.kind === 'start_test' || o.kind === 'apply_results' || o.kind === 'pass')
  ) {
    const startOpt =
      opts.find((o) => o.kind === 'start_test' || o.kind === 'apply_results') ??
      opts.find((o) => o.kind === 'pass');
    if (startOpt) {
      return {
        answerPayload: question.buildAnswer(startOpt.answerIndex),
        selectedLabelZh: startOpt.labelZh,
        reasoningZh: 'L0 规则直通：当前检定无可投入卡牌或快速能力，直接结算检定。',
      };
    }
  }

  // 4. ChooseOneAtATimeWithAuto with only 1 real item (auto_all + 1 item are identical)
  if (question.rawTag === 'ChooseOneAtATimeWithAuto' && opts.length === 2 && opts[0].kind === 'auto_all') {
    return {
      answerPayload: question.buildAnswer(0),
      selectedLabelZh: opts[0].labelZh,
      reasoningZh: 'L0 规则直通：仅剩 1 项待逐一结算，自动确认。',
    };
  }

  return null;
}
