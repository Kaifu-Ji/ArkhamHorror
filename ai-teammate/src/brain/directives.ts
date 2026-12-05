import type { FormattedChoiceQuestion, FormattedOption } from '../translator/choiceFormatter.js';

/**
 * Human directives are hard constraints. Agreements are stored as rigid English commands
 * ("MUST ...", "DO NOT ..."); softening hedges are stripped so later prompts cannot read them as optional.
 */
export function rigidDirective(text: string): string {
  return text
    .replace(/,?\s*(?:only\s+)?(?:if|when|where)\s+(?:it is\s+|it's\s+)?(?:feasible|possible|practical|practicable|safe|convenient|appropriate|the situation (?:permits|allows)|circumstances (?:permit|allow))\b/gi, '')
    .replace(/,?\s*(?:as\s+(?:much\s+as\s+)?(?:possible|feasible))\b/gi, '')
    .replace(/\b(?:should|ought to|will try to|tries to|try to|plans to|aims to)\s+not\b/gi, 'MUST NOT')
    .replace(/\b(?:should|ought to|will try to|tries to|try to|plans to|aims to|will)\b/gi, 'MUST')
    .replace(/\b(?:avoid|refrain from)\s+/gi, 'DO NOT ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;])/g, '$1')
    .trim();
}

type Act = 'engage' | 'fight' | 'evade' | 'move' | 'investigate' | 'resign' | 'draw' | 'resource' | 'play';

const ACT_WORDS: Array<[Act, RegExp]> = [
  ['engage', /\b(?:engag\w*|pull\w*|aggro|tank\w*|draw\w* (?:the )?(?:enemy|enemies|aggro))\b/i],
  ['fight', /\b(?:fight\w*|attack\w*|shoot\w*)\b/i],
  ['evade', /\bevad\w*\b/i],
  ['move', /\b(?:mov\w*|leav\w*|go(?:ing)? (?:to|back))\b/i],
  ['investigate', /\binvestigat\w*\b/i],
  ['resign', /\bresign\w*\b/i],
];

const OPTION_ACT: Array<[Act, RegExp]> = [
  ['engage', /^(?:\[Engage\]|Engage\b)/],
  ['fight', /^(?:\[Fight\]|Fight\b)/],
  ['evade', /^(?:\[Evade\]|Evade\b)/],
  ['move', /^(?:\[Move\]|Move to\b)/],
  ['investigate', /^(?:\[Investigate\]|Investigate\b)/],
  ['resign', /^(?:\[Resign\]|Resign\b)/],
];

/** Actions forbidden by "DO NOT / MUST NOT / NEVER ..." clauses of active human directives. */
export function prohibitedActs(directives: string[]): Set<Act> {
  const out = new Set<Act>();
  for (const d of directives) {
    for (const clause of d.split(/[.;,]|\bbut\b|\bthen\b|\band\b(?= (?:MUST|go|move|investigate|attempt))/i)) {
      const m = clause.match(/\b(?:DO NOT|DON'T|MUST NOT|NEVER|NO|WITHOUT)\b(.*)$/i);
      if (!m) continue;
      for (const [act, re] of ACT_WORDS) if (re.test(m[1])) out.add(act);
    }
  }
  return out;
}

export function optionAct(option: FormattedOption): Act | undefined {
  return OPTION_ACT.find(([, re]) => re.test(option.labelEn))?.[0];
}

/** Removes options that a live human prohibition forbids, as long as at least one legal option remains. */
export function applyHumanProhibitions(question: FormattedChoiceQuestion, directives: string[]) {
  const banned = prohibitedActs(directives);
  if (!banned.size) return { question, removed: [] as FormattedOption[] };
  const removed = question.options.filter((o) => {
    const act = optionAct(o);
    return act !== undefined && banned.has(act);
  });
  const kept = question.options.filter((o) => !removed.includes(o));
  if (!removed.length || !kept.length) return { question, removed: [] as FormattedOption[] };
  return { question: { ...question, options: kept }, removed };
}

export function formatDirectiveBlock(directives: string[]) {
  if (!directives.length) return '';
  return `## ACTIVE HUMAN TEAMMATE ORDERS (hard constraints; newest last; override your own risk estimate of the human's position)\n` +
    directives.map((d, i) => `${i + 1}. ${d}`).join('\n');
}
