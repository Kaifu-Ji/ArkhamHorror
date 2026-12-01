import type { AnswerPayload, RawGame } from '../types/arkham.js';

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

    let res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (res.status === 401) {
      const freshToken = await this.ensureAuthenticated(true);
      headers.set('Authorization', `Token ${freshToken}`);
      res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    }
    return res;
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

  async fetchGame(gameId: string): Promise<FetchGameResponse> {
    const res = await this.authRequest(`/api/v1/arkham/games/${gameId}?_=${Date.now()}`, {
      method: 'GET',
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Fetch game ${gameId} failed (${res.status}): ${body.slice(0, 300)}`);
    }
    return (await res.json()) as FetchGameResponse;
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
