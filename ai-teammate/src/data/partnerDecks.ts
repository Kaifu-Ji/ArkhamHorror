import type { PresetDeck } from './presetDecks.js';

export const COMMUNITY_PARTNER_DECKS: PresetDeck[] = [
  {
    id: 'zoey-samaras-64403',
    investigatorCode: '02001',
    investigatorNameZh: '佐伊·萨马拉斯',
    investigatorNameEn: 'Zoey Samaras',
    role: 'fighter',
    roleLabelZh: '战斗 / 队友保护',
    summaryZh: '附魔利刃和巡警稳定站场；接怪保护队友，用犯罪现场和证据兼顾线索。',
    pilotingGuideEn: [
      'Mulligan: find Enchanted Blade, .45 Automatic, or Prepared for the Worst. Keep Beat Cop with a weapon and adequate resources. Treat Survival Knife as a backup, not your only proactive damage.',
      'Sequencing: Scene of the Crime must be your first action, tests no skill, and gets two clues when an enemy is at the location. Use it before an action-cost engage or kill; if necessary, engage in a previous turn or use a legal free engagement. Engage for Zoey’s resource, kill, then use Evidence! only if a clue remains.',
      'Combat: protect the clue specialist. Survival Knife needs enemy-phase damage dealt to you before its reaction can fire. Save blade charges, Spectral Razor, and Vicious Blow for meaningful action or damage gains. Practice Makes Perfect can find Vicious Blow or Overpower; check eligible cards and the current test.',
      'Guard before attacking: if Rex is engaged, decide before initiating Fight whether to peel, use testless damage, or take an immediate attack with a stated miss risk. Plan enough attacks for the actual remaining health; compare basic Fight for the last point with conserving ammo or charges.',
      'Economy and defense: use Stand Together when both players benefit. Take a dangerous encounter from your partner only if you can afford its consequences. Logical Reasoning can heal horror or clear Terror while you still have a clue. Resolve Smite the Wicked before it can inflict trauma; do not make a lethal detour.',
      'Upgrades: preserve allies when spending Beat Cop uses; Charisma lets two different allies coexist. Once upgraded, budget Lightning Gun ammo for priority targets and use Extra Ammunition before the gun runs dry.',
    ].join('\n'),
    decklist: {
      id: 'zoey-samaras-64403', name: '佐伊·萨马拉斯：战斗与保护（64403）', url: null,
      investigator_code: '02001', investigator_name: 'Zoey Samaras',
      slots: {
        '01000': 1, '01016': 1, '01018': 2, '01021': 1, '01022': 2, '01025': 2, '01091': 2,
        '02006': 1, '02007': 1, '02184': 2, '03022': 2, '03191': 1, '04017': 2, '04103': 2,
        '04150': 2, '05118': 2, '06155': 1, '06197': 2, '06201': 2, '60118': 2,
      },
      sideSlots: {}, meta: '{}', taboo_id: null,
    },
    upgrades: [
      ['01018', '01028', 2], ['01025', '02299', 2], [null, '02158', 3],
      ['60118', '02148', 3, 1], ['01016', '02301', 5], ['03191', '01026', 1],
    ],
  },
  {
    id: 'rex-murphy-64404',
    investigatorCode: '02002',
    investigatorNameZh: '雷克斯·墨菲',
    investigatorNameEn: 'Rex Murphy',
    role: 'cluever',
    roleLabelZh: '主力线索 / 行动压缩',
    summaryZh: '米兰博士、放大镜与高等教育撑起知识和经济；高余量调查叠加雷克斯能力与推理。',
    pilotingGuideEn: [
      'Mulligan: prioritize Dr. Milan Christopher and Magnifying Glass. Keep a strong investigation commit or playable economy/draw when the opening hand already has an engine. The level-zero Higher Education card is optional if you cannot keep five cards in hand; the Permanent starts in play and is not a mulligan target.',
      'Investigate: aim to succeed by at least two at locations with spare clues. Combine Rex’s ability with Deduction when the clues are there, Perception when you need cards, and Quick Thinking when the extra action is worth committing it and a +2 margin is likely. Check live limits and Rex’s Curse.',
      'Economy: keep five cards for Higher Education. Use Laboratory Assistant, Search for the Truth, and Preposterous Sketches to recover hand size when their costs are justified. Use Shortcut and Working a Hunch to save actions. Reserve Ward of Protection for severe legal targets, and account for its horror.',
      'Survival: have Zoey clear enemies before you investigate or move. Do not spend tempo on the Strange Solution side task unless safely spare; if forced to fight, compare it with evasion and rescue rather than spending actions on low-odds attacks.',
      'Coordinate clue delivery: count only eligible spendable clues, tell Zoey how many and where, and reserve enough actions to reach the payment window. If engaged, call for a peel and let Zoey go first when possible. While waiting, spend actions on safe clues or preparation rather than taking an avoidable attack of opportunity.',
      'Upgrades: bank 5 XP for Permanent Higher Education plus two Pathfinders, replacing both level-zero Higher Educations. Spend Higher Education resources only where a boost meaningfully changes the outcome; use Pathfinder when unengaged and when movement saves an action.',
    ].join('\n'),
    decklist: {
      id: 'rex-murphy-64404', name: '雷克斯·墨菲：线索与支援（64404）', url: null,
      investigator_code: '02002', investigator_name: 'Rex Murphy',
      slots: {
        '01000': 1, '01030': 2, '01033': 2, '01037': 2, '01039': 2, '01065': 2, '01075': 1,
        '01087': 2, '01088': 1, '01090': 2, '02008': 1, '02009': 1, '02020': 2, '02021': 2,
        '02022': 2, '02186': 2, '02227': 2, '02229': 2, '60211': 2,
      },
      sideSlots: {}, meta: '{}', taboo_id: null,
    },
    upgrades: [
      { together: [[null, '02187', 3], ['60211', '02108', 1], ['60211', '02108', 1]] },
      ['01039', '02150', 2], ['01030', '01040', 1], [null, '02158', 3], ['02186', '01043', 4, 1],
    ],
  },
];
