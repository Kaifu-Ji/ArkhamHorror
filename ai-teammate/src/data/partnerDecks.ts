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
      'Sequential mulligan: keep Enchanted Blade, .45 Automatic, or Prepared for the Worst. Without a reliable weapon, keep at least one Survival Knife or Spectral Razor as a fallback; replace duplicates first. Keep playable Beat Cop if you already have weapon access.',
      'Sequencing: Scene of the Crime must be your first action, avoids attacks of opportunity, and gets two clues when an enemy and enough clues are here. Save it for both clues unless one immediately advances the Act or secures a critical Victory location. Do not spend the first action on it when the team needs a rescue more urgently.',
      'Combat: protect the clue specialist. Survival Knife needs enemy-phase damage dealt to you before its reaction can fire. Save blade charges, Spectral Razor, and Vicious Blow for meaningful action or damage gains. Practice Makes Perfect can find Vicious Blow or Overpower; check eligible cards and the current test.',
      'Guard before attacking: if Rex is engaged, pick the legal target before initiating Fight. Use testless lethal damage, or Engage when ordinary Fight would risk hurting Rex and you can soak the resulting attacks. If you have only one action and no reliable kill, peel rather than leave him exposed. Count both investigators’ end-of-round exposure before moving to a threatened space.',
      'Enchanted Blade: its optional payment is a charge, even at zero personal resources. Empower against 2+ HP when the extra damage or attack bonus matters, or when missing would trigger dangerous Retaliate; skip on a safe 1-HP kill. The unboosted attack deals 1 damage. Zoey’s Cross is a separate paid reaction after engagement for 1 testless damage, not a combat boost. Keep Beat Cop as a sustained combat boost and soak rather than a routine one-icon commit.',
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
    id: 'rex-murphy-pro',
    investigatorCode: '02002',
    investigatorNameZh: '雷克斯·墨菲',
    investigatorNameEn: 'Rex Murphy',
    role: 'cluever',
    roleLabelZh: '现代线索核 / 强保命支援',
    summaryZh: '凄惨传略、放大镜与米兰博士组成线索+抽牌+经济引擎；否决存在、守护结界、闪躲与逻辑推理护住自己和主战队友。',
    pilotingGuideEn: [
      'Sequential mulligan: keep Dr. Milan Christopher, Grim Memoir, Magnifying Glass or Pathfinder. Without any of them, keep Burning the Midnight Oil or Laboratory Assistant as the playable fallback. Never keep a hand of only defensive Fast cards (Ward of Protection, Deny Existence, Dodge); throw them back to dig for the clue engine. The Permanent starts in play and is not a mulligan target.',
      'Clue and draw engine: the ideal two-hand setup is Magnifying Glass plus Grim Memoir. Prefer the Grim Memoir investigation (+2 intellect, draw 1 when you succeed by 2 or more) with Dr. Milan Christopher in play: one action can discover 2 clues with Rex, draw a card and gain a resource. Play Burning the Midnight Oil when resources are short or as an early investigate (net +2 resources). Watch for the last clue at your location and fire Crack the Case in that Fast window; if a resource-starved fighter shares the location, give the resources to them for weapons. Commit Deduction only when the location still has 2+ clues and a pass by 2 or more is likely.',
      'Economy and hand size: Higher Education (level 0 or the Permanent) only works at 5+ cards in hand, so do not throw away the fifth card on a routine test and switch the engine off. Commit Eureka! to your own or a teammate\'s important test and use it to pull the missing engine piece. Laboratory Assistant refills the hand, raises the hand limit by 2 and soaks 1 damage/2 horror.',
      'Defense and partner support: Deny Existence is free; use it first against lethal or heavy damage, horror, discards or resource loss. Use Ward of Protection on high-impact treacheries and count its 1 horror. Dodge cancels an enemy attack on you or on a fragile teammate at your location; hold it when a low-health or low-sanity partner is engaged. With at least 1 clue, play Logical Reasoning on yourself or a same-location teammate who is under horror pressure (especially a low-sanity fighter) or holding a Terror. Play "I\'ve got a plan!" only with 2+ clues when it kills an engaged enemy outright or lands decisive damage on a boss (intellect attack, up to +3 damage); never fire it with 0 clues.',
      'Human coordination and movement: a human teammate\'s explicit orders and prohibitions always come first. Use Shortcut and, after upgrading, Pathfinder to save actions while following the objective or to reposition a teammate; check engagements before moving.',
      'Upgrades: bank 5 XP for Permanent Higher Education plus two Pathfinders (replacing both level-zero Higher Educations), then Deduction (2), Magnifying Glass (1), Charisma for a second ally slot, Perception (2), Death XIII over one Working a Hunch, and Shortcut (2).',
    ].join('\n'),
    decklist: {
      id: 'rex-murphy-pro', name: '雷克斯·墨菲：现代线索核（凄惨传略/强保命支援）', url: null,
      investigator_code: '02002', investigator_name: 'Rex Murphy',
      slots: {
        '02008': 1, '02009': 1, '01000': 1,
        '01033': 2, '02020': 2, '01030': 2, '09044': 2, '60211': 2,
        '05110': 2, '60214': 2, '02022': 2, '01037': 1, '03191': 1, '02107': 1, '01065': 2, '05032': 2, '01023': 1,
        '01039': 2, '01090': 2, '03231': 2,
      },
      sideSlots: {}, meta: '{}', taboo_id: null,
    },
    upgrades: [
      { together: [[null, '02187', 3], ['60211', '02108', 1], ['60211', '02108', 1]] },
      ['01039', '02150', 2], ['01030', '01040', 1], [null, '02158', 3], ['01090', '60228', 2], ['01037', '05027', 1, 1], ['02022', '03232', 2],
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
      'Sequential mulligan: keep Dr. Milan Christopher, Magnifying Glass or Pathfinder. Keep Laboratory Assistant or another usable clue/draw tool if that is your only affordable fallback. The Permanent starts in play and is not a mulligan target.',
      'Investigate: aim to succeed by at least two at locations with spare clues. Combine Rex’s ability with Deduction when the clues are there, Perception when you need cards, and Quick Thinking when the extra action is worth committing it and a +2 margin is likely. Check live limits and Rex’s Curse.',
      'Economy: before committing from exactly five cards, ask what losing Higher Education costs over the remaining turn. Prefer a payable boost over breaking the engine on a routine test. Restore hand size with efficient draw when it unlocks repeated tests. Use Shortcut and Working a Hunch to save actions. Reserve Ward of Protection for severe legal targets, and count its horror.',
      'Survival: have Zoey clear enemies before you investigate or move. Do not spend tempo on the Strange Solution side task unless safely spare; if forced to fight, compare it with evasion and rescue rather than spending actions on low-odds attacks.',
      'Coordinate clue delivery: count only eligible spendable clues, tell Zoey how many and where, and reserve enough actions to reach the payment window. If engaged, call for a peel and let Zoey go first when possible. Before moving, count the ready unengaged enemies at the destination and who can still act; do not trade a single fight for several enemy-phase attacks just to stand at the exit.',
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
