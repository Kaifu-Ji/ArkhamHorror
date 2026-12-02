import type { AnswerPayload, RawGame } from '../types/arkham.js';
import { object } from './lanDiscovery.js';

export interface LanGameState {
  game: RawGame;
  player: string;
  seq: number;
  rev: number;
  round: number;
  hostChoosesDeck: boolean;
}

export function adaptLanState(value: unknown): LanGameState {
  if (!object(value) || typeof value.id !== 'string' || typeof value.player !== 'string' ||
      typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) ||
      typeof value.rev !== 'number' || !Number.isSafeInteger(value.rev) ||
      !object(value.view) || !object(value.view.game)) {
    throw new Error('主持人返回了不兼容的牌局状态');
  }
  const { id, player, seq, rev, view } = value;
  const game = view.game;
  if (!object(game) || typeof game.phase !== 'string' || !object(game.gameState) ||
      typeof game.gameState.tag !== 'string' || !object(game.question) ||
      typeof game.activeInvestigatorId !== 'string') {
    throw new Error('主持人牌局状态缺少阶段、调查员或问题列表');
  }
  const maps = ['investigators', 'locations', 'enemies', 'assets', 'acts', 'agendas'] as const;
  for (const key of maps) {
    if (!object(game[key]) || !Object.values(game[key]).every(object)) {
      throw new Error(`主持人牌局状态缺少 ${key}`);
    }
  }
  if (!Object.values(game.question).every((question) => object(question) && typeof question.tag === 'string')) {
    throw new Error('主持人返回了不兼容的牌局问题');
  }
  // OnlineView holds the engine's public projection in view.game, not the
  // persisted gameEntities document. Keep optional sections and card attributes intact.
  return {
    game: {
      ...game,
      id,
      scenarioSteps: typeof game.scenarioSteps === 'number' ? game.scenarioSteps : rev,
    } as RawGame,
    player, seq, rev,
    round: typeof value.round === 'number' ? value.round : 0,
    hostChoosesDeck: view.hostChoosesDeck === true,
  };
}

export function lanAnswerRequest(state: LanGameState, payload: AnswerPayload, auto: boolean) {
  const args = { player: state.player, seq: state.seq, auto };
  switch (payload.tag) {
    case 'Answer':
      return { method: 'choice', args: { ...args, index: payload.contents.choice, follow: false } };
    case 'OrderedAnswer':
      return { method: 'answer', args: {
        ...args,
        answer: { tag: payload.tag, contents: { ...payload.contents, playerId: state.player, questionVersion: null } },
        follow: false,
      } };
    case 'AmountsAnswer':
    case 'PaymentAmountsAnswer':
      return { method: 'amounts', args: { ...args, values: payload.contents.amounts } };
    case 'DeckListAnswer':
      return { method: 'selectDeck', args: { ...args, deck: payload.deckList } };
    case 'CampaignStepAnswer':
      return { method: 'continue', args };
  }
}
