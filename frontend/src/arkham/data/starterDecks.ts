export interface StarterDecklist {
  id: string
  name: string
  url: null
  investigator_code: string
  investigator_name: string
  slots: Record<string, number>
  sideSlots: Record<string, number>
  taboo_id: null
}

export interface StarterDeck {
  id: string
  investigatorCode: string
  investigatorName: string
  decklist: StarterDecklist
}

function starter(
  id: string,
  investigatorCode: string,
  investigatorName: string,
  signatures: [string, string],
  pairs: string[],
): StarterDeck {
  return {
    id,
    investigatorCode,
    investigatorName,
    decklist: {
      id: `starter-${id}`,
      name: `${investigatorName} Starter Deck`,
      url: null,
      investigator_code: investigatorCode,
      investigator_name: investigatorName,
      slots: {
        ...Object.fromEntries(pairs.map((code) => [code, 2])),
        [signatures[0]]: 1,
        [signatures[1]]: 1,
        '01000': 1, // The engine replaces this with a random basic weakness.
      },
      sideSlots: {},
      taboo_id: null,
    },
  }
}

// Each list uses 30 level-zero cards from the Revised Core card pool, in addition
// to the signatures. Only Zoey and her signatures require The Dunwich Legacy.
export const STARTER_DECKS: readonly StarterDeck[] = [
  // Roland: .45 Automatic and Machete for combat; Magnifying Glass and Deduction for clues.
  starter('roland', '01001', 'Roland Banks', ['01006', '01007'], [
    '01016', '01018', '01020', '01021', '01022', '01023', '01025',
    '01030', '01033', '01037', '01039', '01087', '01088', '01089', '01091',
  ]),
  // Zoey: a Guardian fighter with four off-class Seeker cards for clue support.
  starter('zoey', '02001', 'Zoey Samaras', ['02006', '02007'], [
    '01016', '01018', '01020', '01021', '01022', '01023', '01024', '01025',
    '01030', '01037', '01087', '01088', '01089', '01091', '01093',
  ]),
  // Daisy: Old Book of Lore for card draw, plus Shrivelling and Ward of Protection.
  starter('daisy', '01002', 'Daisy Walker', ['01008', '01009'], [
    '01030', '01031', '01032', '01033', '01035', '01036', '01037', '01039',
    '01059', '01060', '01064', '01065', '01088', '01089', '01090',
  ]),
  // Agnes: Shrivelling and Forbidden Knowledge for damage; Lucky! as a safety net.
  starter('agnes', '01004', 'Agnes Baker', ['01012', '01013'], [
    '01058', '01059', '01060', '01063', '01064', '01065', '01066', '01067',
    '01075', '01079', '01080', '01087', '01088', '01089', '01093',
  ]),
  // Wendy: evasion, clue events, and Rogue cards that reward evading enemies.
  starter('wendy', '01005', 'Wendy Adams', ['01014', '01015'], [
    '01046', '01048', '01050', '01072', '01074', '01075', '01076', '01078',
    '01079', '01080', '01081', '01087', '01088', '01092', '01093',
  ]),
  // Skids: Guardian weapons and damage boosts with the Rogue ally and evade kit.
  starter('skids', '01003', '"Skids" O\'Toole', ['01010', '01011'], [
    '01016', '01020', '01023', '01025', '01047', '01048', '01049', '01050',
    '01051', '01052', '01087', '01088', '01091', '01092', '01093',
  ]),
]
