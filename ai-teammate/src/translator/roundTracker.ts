import type { RawGame } from '../types/arkham.js';

/** Counts rounds by observing entries into the Investigation phase when the engine does not report roundCount. */
export class RoundTracker {
  private gameId?: string;
  private scenario?: string;
  private phase?: string;
  private rounds = 0;

  observe(game: RawGame): number | undefined {
    if (game.roundCount != null) return game.roundCount;
    const scenario = (game.scenario ?? game.mode?.These?.[1] ?? game.mode?.That)?.id;
    if (game.id !== this.gameId || scenario !== this.scenario) {
      this.gameId = game.id;
      this.scenario = scenario;
      this.phase = undefined;
      this.rounds = 0;
    }
    if (game.phase === 'InvestigationPhase' && this.phase !== game.phase && !game.inSetup) this.rounds++;
    this.phase = game.phase;
    return this.rounds > 0 ? this.rounds : undefined;
  }
}
