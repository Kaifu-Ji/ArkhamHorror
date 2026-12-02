import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AppConfig } from '../config.js';
import type { TokenUsage } from '../types/ai.js';
import type { FormattedOption } from '../translator/choiceFormatter.js';
import { meteredFetch, type ModelRequestMeter } from './modelRequestMeter.js';

const execFileAsync = promisify(execFile);

export interface SystemOneResult {
  chosenAnswerIndex: number;
  chosenOptionKey: string;
  confidence: number;
  topProbability: number;
  probabilities: Record<string, number>;
  riskScore: number;
  escalateProbability: number;
  latencyMs: number;
  usage: TokenUsage | null;
  model: string;
}

interface SystemOneApiResponse {
  model?: string;
  answers?: {
    best_choice?: {
      type: 'choice';
      choice: string;
      confidence?: number;
      probabilities?: Record<string, number>;
    };
    risk_level?: {
      type: 'score';
      score?: number;
      confidence?: number;
    };
    escalate_to_system2?: {
      type: 'noul';
      noul?: number;
    };
  };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

export class SystemOneClient {
  private cachedEntraToken: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly cfg: AppConfig['system1'],
    private readonly signal?: AbortSignal,
    private readonly onThrottle?: () => void,
    private readonly meter?: ModelRequestMeter,
  ) {}

  get isEnabled(): boolean {
    return Boolean(this.cfg.enabled && this.cfg.endpoint && this.cfg.deployment);
  }

  get deploymentName(): string {
    return this.cfg.deployment;
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    if (this.cfg.authMode === 'api-key' && this.cfg.apiKey) {
      return { 'api-key': this.cfg.apiKey };
    }
    const token = await this.getEntraToken();
    return { Authorization: `Bearer ${token}` };
  }

  private async getEntraToken(): Promise<string> {
    if (this.cachedEntraToken && Date.now() < this.cachedEntraToken.expiresAt - 60_000) {
      return this.cachedEntraToken.token;
    }
    const azCmd = process.platform === 'win32' ? 'az.cmd' : 'az';
    const { stdout } = await execFileAsync(azCmd, [
      'account',
      'get-access-token',
      '--resource',
      'https://cognitiveservices.azure.com',
      '--query',
      '{token:accessToken,expiresOn:expires_on}',
      '-o',
      'json',
    ], { signal: this.signal });
    const parsed = JSON.parse(stdout) as { token: string; expiresOn?: number };
    const expiresAt = parsed.expiresOn ? parsed.expiresOn * 1000 : Date.now() + 45 * 60_000;
    this.cachedEntraToken = { token: parsed.token, expiresAt };
    return parsed.token;
  }

  /**
   * Evaluates a bounded micro-decision using Microsoft-Decision-1.1's parallel
   * choice + score + noul primitives in a single HTTP request.
   */
  async evaluateChoice(params: {
    compactStateEn: string;
    tacticalMemoryCompact: string;
    promptEn: string;
    options: FormattedOption[];
  }): Promise<SystemOneResult> {
    if (!this.isEnabled) {
      throw new Error('System 1 (Microsoft-Decision-1.1) is not configured');
    }

    const criteria: Record<string, string> = {};
    const keyToAnswerIndex = new Map<string, number>();

    params.options.forEach((opt, i) => {
      const key = `opt_${i}`;
      keyToAnswerIndex.set(key, opt.answerIndex);
      const detail = opt.detailEn ? ` — ${opt.detailEn.slice(0, 140)}` : '';
      criteria[key] = `${opt.labelEn}${detail}`;
    });

    const stateText = [
      params.compactStateEn,
      params.tacticalMemoryCompact ? `Tactical Notes: ${params.tacticalMemoryCompact}` : '',
      `Prompt: ${params.promptEn}`,
    ]
      .filter(Boolean)
      .join('\n');

    const body = {
      model: this.cfg.deployment,
      state: stateText,
      questions: {
        best_choice: {
          type: 'choice',
          instructions:
            'Pick the strongest legal Arkham LCG option using live enemies, visible costs and round priorities. Prefer safe objective progress to filler. An Act advance differs from buying a new enemy; only spawn with a handling plan and enough actions. Prefer Engage to risky friendly fire. Skip a commit without material odds, margin or effect; protect core tools. Do not investigate an empty location without a printed benefit. An ordinary Agenda flip is not defeat. Only consider resignation for otherwise unavoidable lethal harm or a verified terminal deadline.',
          criteria,
        },
        risk_level: {
          type: 'score',
          instructions:
            'How tactically risky or consequential is this decision right now in Arkham Horror LCG?',
          criteria: ['Trivial', 'Low', 'Moderate', 'High', 'Critical'],
        },
        escalate_to_system2: {
          type: 'noul',
          instructions:
            'Should this decision be escalated to a slower deep-reasoning LLM instead of acting immediately?',
          criteria: {
            true: 'High-stakes trade-off, lethal danger, boss/elite fight, close ambiguous choice, or conflicts with tactical agreements requiring multi-step planning.',
            false: 'Clear routine micro-decision (obvious fast window pass, clear soak target, straightforward commit or obvious best action).',
          },
        },
      },
    };

    const url = `${this.cfg.endpoint}/providers/microsoft/v1/systemone`;
    const authHeaders = await this.getAuthHeaders();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    const t0 = performance.now();
    const signal = this.signal ? AbortSignal.any([controller.signal, this.signal]) : controller.signal;

    try {
      const request: RequestInit = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify(body),
        signal,
      };
      const parseUsage = (payload: SystemOneApiResponse) => payload.usage ? {
        inputTokens: payload.usage.input_tokens ?? 0,
        outputTokens: payload.usage.output_tokens ?? 0,
      } : null;
      let payload: SystemOneApiResponse;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const result = await meteredFetch(url, request, 0, this.meter, async (res) => {
          if (res.status === 429) {
            this.onThrottle?.();
            const milliseconds = res.headers.get('retry-after-ms') ?? res.headers.get('x-ms-retry-after-ms');
            const retryAfter = res.headers.get('retry-after');
            const delay = milliseconds ? Number(milliseconds)
              : retryAfter ? (/^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now())
              : NaN;
            const wait = Number.isFinite(delay) ? Math.max(100, delay) : 500 * 2 ** attempt;
            if (attempt < 2 && performance.now() - t0 + wait < this.cfg.timeoutMs) {
              await res.body?.cancel();
              return { wait } as const;
            }
          }
          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw new Error(`SystemOne HTTP ${res.status}: ${errBody.slice(0, 300)}`);
          }
          return { payload: await res.json() as SystemOneApiResponse } as const;
        }, (result) => result.payload ? parseUsage(result.payload) : null);
        if (result.payload) {
          payload = result.payload;
          break;
        }
        await sleep(result.wait, undefined, { signal });
      }

      const latencyMs = Math.round(performance.now() - t0);
      const choiceAns = payload.answers?.best_choice;
      if (!choiceAns || !keyToAnswerIndex.has(choiceAns.choice)) {
        throw new Error(`SystemOne returned invalid choice: ${JSON.stringify(choiceAns)}`);
      }

      const probs = choiceAns.probabilities ?? {};
      const topProbability = probs[choiceAns.choice] ?? choiceAns.confidence ?? 0;
      const confidence = choiceAns.confidence ?? topProbability;
      const riskScore = payload.answers?.risk_level?.score ?? 1.5;
      const escalateProbability = payload.answers?.escalate_to_system2?.noul ?? 0.5;

      return {
        chosenAnswerIndex: keyToAnswerIndex.get(choiceAns.choice)!,
        chosenOptionKey: choiceAns.choice,
        confidence,
        topProbability,
        probabilities: probs,
        riskScore,
        escalateProbability,
        latencyMs,
        usage: parseUsage(payload),
        model: payload.model || this.cfg.deployment,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
