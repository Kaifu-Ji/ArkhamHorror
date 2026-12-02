import type { AnswerPayload, ArkhamDBDecklist, RawGame } from '../types/arkham.js';

export interface FetchGameResponse {
  playerId: string;
  multiplayerMode: string;
  game: RawGame;
}

export class ArkhamApiClient {
  private token: string | null = null;
  private authPromise: Promise<string> | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly botUsername: string,
    private readonly botEmail: string,
    private readonly botPassword: string,
    private readonly signal?: AbortSignal,
  ) {}

  getToken(): string | null {
    return this.token;
  }

  async ensureAuthenticated(forceRefresh = false): Promise<string> {
    if (this.token && !forceRefresh) return this.token;
    if (this.authPromise) return this.authPromise;

    this.authPromise = this.authenticateOrRegister().finally(() => {
      this.authPromise = null;
    });
    return this.authPromise;
  }

  private async authenticateOrRegister(): Promise<string> {
    // 1. Try existing bot account login first
    const loginRes = await fetch(`${this.baseUrl}/api/v1/authenticate`, {
      method: 'POST',
      signal: this.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: this.botEmail, password: this.botPassword }),
    });

    if (loginRes.ok) {
      const data = (await loginRes.json()) as { token?: string };
      if (data.token) {
        this.token = data.token;
        return data.token;
      }
    }

    // 2. Otherwise register the dedicated local bot account
    const regRes = await fetch(`${this.baseUrl}/api/v1/register`, {
      method: 'POST',
      signal: this.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: this.botUsername,
        email: this.botEmail,
        password: this.botPassword,
      }),
    });

    if (regRes.ok) {
      const data = (await regRes.json()) as { token?: string };
      if (data.token) {
        this.token = data.token;
        return data.token;
      }
    }

    const errText = await regRes.text().catch(() => '');
    throw new Error(
      `Failed to authenticate or register bot account (${this.botEmail}): login=${loginRes.status}, register=${regRes.status} ${errText.slice(0, 200)}`,
    );
  }

  private async authRequest(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.ensureAuthenticated();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Token ${token}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const request = { signal: this.signal, ...init, headers };
    let res = await fetch(`${this.baseUrl}${path}`, request);
    if (res.status === 401) {
      const freshToken = await this.ensureAuthenticated(true);
      headers.set('Authorization', `Token ${freshToken}`);
      res = await fetch(`${this.baseUrl}${path}`, request);
    }
    return res;
  }

  async createCampaign(difficulty: 'Standard' | 'Hard', name: string): Promise<string> {
    const res = await this.authRequest('/api/v1/arkham/games', {
      method: 'POST',
      body: JSON.stringify({
        deckIds: [null], playerCount: 2, campaignId: '01', scenarioId: null,
        difficulty, campaignName: name, multiplayerVariant: 'WithFriends',
        includeTarotReadings: false, options: [], achievementsEnabled: false, allowSpectators: true,
      }),
    });
    if (!res.ok) throw new Error(`Create campaign failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const game = await res.json() as { id?: string };
    if (!game.id) throw new Error('Create campaign response has no game ID');
    return game.id;
  }

  async upgradeDeck(gameId: string, investigatorId: string, deckList?: ArkhamDBDecklist): Promise<void> {
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}/decks`, {
      method: 'PUT',
      body: JSON.stringify({ investigatorId, deckList }),
    });
    if (!res.ok) throw new Error(`Upgrade deck failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }

  async findCampaign(name: string): Promise<string | undefined> {
    const res = await this.authRequest('/api/v1/arkham/games');
    if (!res.ok) throw new Error(`List own campaigns failed (${res.status})`);
    const matches = (await res.json() as { id: string; name: string }[]).filter((game) => game.name === name);
    if (matches.length > 1) throw new Error('Multiple campaigns match this runner checkpoint');
    return matches[0]?.id;
  }

  async joinGame(gameId: string): Promise<RawGame> {
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}/join`, {
      method: 'PUT',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Join game ${gameId} failed (${res.status}): ${body.slice(0, 300)}`);
    }
    return (await res.json()) as RawGame;
  }

  async findGame(gameId: string): Promise<FetchGameResponse | undefined> {
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}?_=${Date.now()}`, {
      method: 'GET',
    });
    if (res.status === 404) return undefined;
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Fetch game ${gameId} failed (${res.status}): ${body.slice(0, 300)}`);
    }
    return (await res.json()) as FetchGameResponse;
  }

  async fetchGame(gameId: string): Promise<FetchGameResponse> {
    const result = await this.findGame(gameId);
    if (!result) throw new Error(`Game ${gameId} does not exist or is not owned by this seat`);
    return result;
  }

  async submitAnswerHttp(gameId: string, answer: AnswerPayload): Promise<void> {
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}`, {
      method: 'PUT',
      body: JSON.stringify(answer),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Submit answer to ${gameId} failed (${res.status}): ${body.slice(0, 300)}`);
    }
  }

  async sayInGameLog(gameId: string, investigatorId: string, text: string): Promise<void> {
    const cleanText = text.trim().slice(0, 260);
    if (!cleanText) return;
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}/raw`, {
      method: 'PUT',
      body: JSON.stringify({
        gameMessage: {
          tag: 'ChatMessage',
          contents: [investigatorId, null, cleanText],
        },
      }),
    });
    if (!res.ok) {
      // Non-fatal: chat mirroring should never break gameplay
      const body = await res.text().catch(() => '');
      console.warn(`[ArkhamApiClient] sayInGameLog failed (${res.status}): ${body.slice(0, 160)}`);
    }
  }

  async validateDeck(deckList: unknown): Promise<{ valid: boolean; error?: string }> {
    const res = await this.authRequest('/api/v1/arkham/decks/validate', {
      method: 'POST',
      body: JSON.stringify(deckList),
    });
    if (res.ok) return { valid: true };
    const body = await res.text().catch(() => '');
    return { valid: false, error: `${res.status}: ${body.slice(0, 200)}` };
  }
}
