export type TokenMap = Record<string, number> | Array<[string, number]>;

export interface RawCardContents {
  tag?: string;
  id: string;
  cardCode: string;
  originalCardCode?: string;
  isFlipped?: boolean;
  facedown?: boolean;
  tokens?: TokenMap;
  owner?: string;
}

export type RawCard =
  | RawCardContents
  | { tag: 'PlayerCard'; contents: RawCardContents }
  | { tag: 'EncounterCard'; contents: RawCardContents }
  | { tag: 'VengeanceCard'; contents: RawCard };

export interface RawName {
  title: string;
  subtitle?: string | null;
}

export interface RawPlacement {
  tag: string;
  contents?: unknown;
}

export interface RawInvestigator {
  id: string;
  playerId: string;
  cardCode: string;
  name?: RawName;
  class?: string;
  health: number;
  sanity: number;
  willpower: number;
  intellect: number;
  combat: number;
  agility: number;
  modifiedWillpower?: number | null;
  modifiedIntellect?: number | null;
  modifiedCombat?: number | null;
  modifiedAgility?: number | null;
  tokens?: TokenMap;
  assignedHealthDamage?: number;
  assignedSanityDamage?: number;
  location?: string;
  placement?: RawPlacement;
  remainingActions?: number;
  endedTurn?: boolean;
  engagedEnemies?: string[];
  assets?: string[];
  events?: string[];
  skills?: string[];
  treacheries?: string[];
  hand?: RawCard[];
  handSizeLimit?: number;
  discard?: RawCardContents[];
  deck?: RawCard[];
  deckSize?: number;
  connectedLocations?: string[];
  playProhibitions?: [string, unknown[]][];
  commitProhibitions?: [string, unknown[]][];
  cannotDiscoverClues?: unknown[];
  cannotSpendClues?: unknown[];
  defeated?: boolean;
  resigned?: boolean;
  eliminated?: boolean;
  form?: { tag: string };
  physicalTrauma?: number;
  mentalTrauma?: number;
  xp?: number;
  spentXp?: number;
  supplies?: string[];
  keys?: unknown[];
  seals?: unknown[];
  modifiers?: unknown[];
}

export interface RawLocation {
  id: string;
  cardId?: string;
  cardCode: string;
  label?: string;
  tokens?: TokenMap;
  shroud?: { tag?: string; contents?: number } | number | null;
  modifiedShroud?: number | null;
  printedShroud?: number | null;
  revealed: boolean;
  exhausted?: boolean;
  investigators?: string[];
  enemies?: string[];
  treacheries?: string[];
  assets?: string[];
  connectedLocations?: string[];
  grantedConnections?: string[];
  floodLevel?: string | null;
  keys?: unknown[];
  modifiers?: unknown[];
  concealedCards?: string[];
}

export interface RawEnemy {
  id: string;
  cardId?: string;
  cardCode: string;
  tokens?: TokenMap;
  exhausted?: boolean;
  engagedInvestigators?: string[];
  placement?: RawPlacement;
  healthDamage?: number;
  sanityDamage?: number;
  modifiedFight?: number | null;
  modifiedHealth?: number | null;
  modifiedEvade?: number | null;
  printedFight?: number | null;
  printedHealth?: number | null;
  printedEvade?: number | null;
  flipped?: boolean;
  defeated?: boolean;
  modifiers?: unknown[];
}

export interface RawAsset {
  id: string;
  cardId?: string;
  cardCode: string;
  owner?: string | null;
  controller?: string | null;
  slots?: string[];
  health?: number | null;
  sanity?: number | null;
  modifiedHealth?: number | null;
  modifiedSanity?: number | null;
  tokens?: TokenMap;
  exhausted?: boolean;
  permanent?: boolean;
  flipped?: boolean;
  placement?: RawPlacement;
  modifiers?: unknown[];
}

export interface RawTreachery {
  id: string;
  cardId?: string;
  cardCode: string;
  placement?: RawPlacement;
  tokens?: TokenMap;
  owner?: string | null;
}

export interface RawAgenda {
  id: string;
  deckId?: number;
  doom?: number;
  tokens?: TokenMap;
  flipped?: boolean;
  sequence?: { agendaSequenceStep?: number; agendaSequenceSide?: string; step?: number; side?: string };
  printedDoomThreshold?: number | null;
  modifiedDoomThreshold?: number | null;
  doomThreshold?: { tag: string; contents?: unknown };
}

export interface RawAct {
  id: string;
  advanceCost?: { tag: string; contents?: unknown } | null;
  tokens?: TokenMap;
  sequence?: [number, string] | { number?: number; side?: string } | { tag: 'Sequence'; contents: [number, string] };
}

export interface RawChaosToken {
  id?: string;
  face?: string;
  chaosTokenFace?: string;
}

export interface RawChaosTokenFaceEffect {
  name?: string | null;
  cardCode?: string | null;
  value?: number | null;
  text?: string | null;
  applied?: boolean;
}

export interface RawChaosTokenValueEntry {
  face: string;
  count: number;
  value: number | null;
  autoFail: boolean;
  autoSuccess: boolean;
  revealsAnother: boolean;
  effects?: RawChaosTokenFaceEffect[];
}

export interface RawSkillTestValueBreakdown {
  tokens: RawChaosTokenValueEntry[];
  skillValue: number;
  difficulty: number;
  failTies: boolean;
  autoFailIfSucceedByAtLeast?: number[];
}

export interface RawSkillTest {
  investigator?: string;
  action?: string | null;
  type?: { tag?: string; contents?: unknown };
  difficulty?: unknown;
  modifiedDifficulty?: number | null;
  modifiedSkillValue?: number | null;
  iconValues?: Array<[{ tag: string; contents?: string }, number]>;
  step?: string;
  committedCards?: Record<string, RawCard[]>;
  revealedChaosTokens?: RawChaosToken[];
  valueBreakdown?: RawSkillTestValueBreakdown | null;
  target?: { tag?: string; contents?: unknown };
  source?: { tag?: string; contents?: unknown };
}

export interface RawCampaignStep {
  tag: string;
  contents?: unknown;
}

interface RawCampaign {
  id?: string;
  name?: string;
  difficulty?: string;
  step?: RawCampaignStep | null;
  log?: unknown;
  chaosBag?: string[];
  decks?: Record<string, RawCard[]>;
  resolutions?: Record<string, unknown>;
}

export interface RawScenario {
  id: string;
  name?: RawName;
  difficulty?: string;
  reference?: string;
  started?: boolean;
  campaignStep?: RawCampaignStep | null;
  step?: RawCampaignStep | null;
  chaosBag?: {
    chaosTokens?: RawChaosToken[];
  };
  discard?: RawCardContents[];
  victoryDisplay?: RawCard[];
  tokens?: TokenMap;
  encounterDeck?: RawCardContents[];
  encounterDecks?: Record<string, unknown>;
  actStack?: Record<string, RawCard[]>;
  agendaStack?: Record<string, RawCard[]> | Array<[number, RawCard[]]>;
}

export interface RawGame {
  id: string;
  name?: string;
  gameState: { tag: string; contents?: unknown };
  outcome?: { result?: string; certainty?: string } | null;
  inSetup?: boolean;
  phase: string;
  phaseStep?: { tag?: string; contents?: unknown } | string | null;
  inAction?: boolean;
  activeInvestigatorId: string;
  turnPlayerInvestigatorId?: string | null;
  leadInvestigatorId?: string;
  activePlayerId?: string;
  playerOrder?: string[];
  playerCount?: number;
  scenarioSteps: number;
  roundCount?: number;
  undoRoundStep?: number | null;
  totalDoom?: number;
  totalClues?: number;
  encounterDeckSize?: number;
  investigators: Record<string, RawInvestigator>;
  otherInvestigators?: Record<string, RawInvestigator>;
  locations: Record<string, RawLocation>;
  enemies: Record<string, RawEnemy>;
  assets: Record<string, RawAsset>;
  treacheries?: Record<string, RawTreachery>;
  events?: Record<string, { id: string; cardCode: string; controller?: string; owner?: string; placement?: RawPlacement; tokens?: TokenMap }>;
  skills?: Record<string, { id: string; cardCode: string; owner?: string }>;
  acts: Record<string, RawAct>;
  agendas: Record<string, RawAgenda>;
  mode?: {
    This?: RawCampaign;
    That?: RawScenario;
    These?: [RawCampaign, RawScenario];
  } | null;
  scenario?: RawScenario | null;
  campaign?: RawCampaign | null;
  question: Record<string, RawQuestion>;
  skillTest?: RawSkillTest | null;
  skillTestResults?: {
    skillTestResultsSkillValue?: number;
    skillTestResultsIconValue?: number;
    skillTestResultsChaosTokensValue?: number;
    skillTestResultsDifficulty?: number;
  } | null;
  focusedCards?: RawCard[];
  focusedChaosTokens?: RawChaosToken[];
  skillTestChaosTokens?: RawChaosToken[];
  activeCard?: RawCard | null;
  cards?: Record<string, RawCard>;
  concealed?: Record<string, unknown>;
  log?: unknown[];
}

export interface RawQuestion {
  tag: string;
  choices?: RawMessage[];
  choiceGroups?: RawMessage[][];
  amount?: number;
  label?: string;
  labelCards?: string[];
  card?: string | null;
  cards?: string[];
  cost?: unknown;
  source?: { tag: string; contents?: unknown };
  tooltip?: string | null;
  question?: RawQuestion;
  flavorText?: unknown;
  readChoices?: { tag: string; contents: unknown };
  readCards?: string[] | null;
  wizardChoices?: Array<{ label: string; flavorText?: unknown }>;
  options?: Array<[string, unknown] | string>;
  cardCodes?: string[];
  amountTargetValue?: RawAmountTarget;
  amountChoices?: RawAmountChoice[];
  paymentAmountTargetValue?: RawAmountTarget | null;
  paymentAmountChoices?: RawPaymentAmountChoice[];
  pointsRemaining?: number;
  chosenSupplies?: string[];
  usedInvestigators?: string[];
  contents?: unknown;
}

export type RawAmountTarget =
  | { tag: 'MaxAmountTarget'; contents: number }
  | { tag: 'MinAmountTarget'; contents: number }
  | { tag: 'TotalAmountTarget'; contents: number }
  | { tag: 'AmountOneOf'; contents: number[] };

export interface RawAmountChoice {
  choiceId: string;
  label: string;
  minBound: number;
  maxBound: number;
}

export interface RawPaymentAmountChoice {
  choiceId: string;
  investigatorId: string;
  minBound: number;
  maxBound: number;
  title: string;
  message?: { tag: string; contents?: unknown };
}

export interface RawMessage {
  tag: string;
  label?: string;
  tooltip?: string;
  investigatorId?: string;
  enemyId?: string;
  skillType?: string;
  cardCode?: string;
  face?: string;
  key?: unknown;
  connection?: string;
  gridLabel?: string;
  scenarioId?: string;
  effectId?: string;
  cost?: unknown;
  flavor?: unknown;
  target?: { tag: string; contents?: unknown; label?: string; innerTag?: string };
  component?: {
    tag: string;
    investigatorId?: string;
    assetId?: string;
    tokenType?: string;
  };
  ability?: {
    type?: { tag: string; actions?: unknown; cost?: unknown; label?: string; abilityType?: unknown };
    source?: { tag: string; contents?: unknown };
    cardCode?: string | null;
    tooltip?: string | null;
    displayAs?: string | null;
    index?: number;
    target?: { tag: string; contents?: unknown } | null;
    basic?: boolean;
  };
  messages?: unknown[];
  pile?: Array<{ cardId: string; cardOwner?: string | null }>;
  step?: unknown;
  tarotCard?: unknown;
}

export interface ArkhamDBDecklist {
  id: string;
  name: string;
  url: string | null;
  investigator_code: string;
  investigator_name: string;
  slots: Record<string, number>;
  sideSlots: Record<string, number>;
  meta?: string | null;
  taboo_id?: number | null;
}

export type AnswerPayload =
  | { tag: 'Answer'; contents: { choice: number; playerId: string; questionVersion: number } }
  | { tag: 'OrderedAnswer'; contents: { choices: number[]; playerId: string; questionVersion: number } }
  | { tag: 'AmountsAnswer'; contents: { amounts: Record<string, number>; questionVersion: number; playerId: string } }
  | { tag: 'PaymentAmountsAnswer'; contents: { amounts: Record<string, number>; questionVersion: number; playerId: string } }
  | { tag: 'DeckListAnswer'; deckList: ArkhamDBDecklist; playerId: string }
  | { tag: 'CampaignStepAnswer'; contents: RawCampaignStep };
