import { execFile } from 'node:child_process';
import timers from 'node:timers/promises';
import { promisify } from 'node:util';
import type { AppConfig, System2Provider } from '../config.js';
import type { TokenUsage } from '../types/ai.js';
import { meteredFetch, type ModelRequestMeter } from './modelRequestMeter.js';

const execFileAsync = promisify(execFile);
const MAX_HTTP_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 500;
const DEEPSEEK_THINKING_MIN_TOKENS = 4096;
const DEEPSEEK_THINKING_MIN_TIMEOUT_MS = 60_000;
const DEEPSEEK_RECOVERY_TIMEOUT_MS = 15_000;

const isTimeout = (error: unknown) => error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name);

function retryAfterMs(headers: Headers): number {
  const retryAfter = headers.get('retry-after');
  const standardDelay = retryAfter === null ? 0
    : /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000
    : Date.parse(retryAfter) - Date.now();
  const azureDelays = ['retry-after-ms', 'x-ms-retry-after-ms'].map((name) => {
    const value = headers.get(name);
    return value !== null && /^\d+$/.test(value) ? Number(value) : 0;
  });
  return Math.max(0, standardDelay || 0, ...azureDelays);
}

async function withHttpRetries<T>(
  url: string,
  request: RequestInit,
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  consume: (response: Response, latencyMs: number) => Promise<T>,
  onThrottle?: () => void,
  metering?: { meter: ModelRequestMeter; maxOutput: number; usage: (result: T) => TokenUsage | null },
): Promise<T> {
  const controller = new AbortController();
  const signal = parentSignal ? AbortSignal.any([controller.signal, parentSignal]) : controller.signal;
  // The original HTTP timeout covers every attempt, including backoff and body reads.
  const startedAt = performance.now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const result = await meteredFetch(url, { ...request, signal }, metering?.maxOutput ?? 0, metering?.meter, async (response) => {
        if (response.status === 429) onThrottle?.();
        signal.throwIfAborted();
        const elapsedMs = performance.now() - startedAt;
        const retryable = response.status === 429 || (response.status >= 500 && response.status < 600);
        if (retryable && attempt < MAX_HTTP_RETRIES) {
          const delay = Math.ceil(Math.max(INITIAL_RETRY_DELAY_MS * 2 ** attempt, retryAfterMs(response.headers)));
          if (elapsedMs + delay < timeoutMs) {
            void response.body?.cancel().catch(() => undefined);
            return { kind: 'retry', delay } as const;
          }
        }
        return { kind: 'complete', value: await consume(response, Math.round(elapsedMs)) } as const;
      }, (result) => result.kind === 'complete' ? metering?.usage(result.value) ?? null : null);
      if (result.kind === 'retry') {
        await timers.setTimeout(result.delay, undefined, { signal });
        continue;
      }
      signal.throwIfAborted();
      return result.value;
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionOptions {
  jsonMode?: boolean;
  maxTokens?: number;
  quick?: boolean;
  purpose?: 'opening' | 'macro' | 'tactical';
}

export interface System2Response {
  text: string;
  latencyMs: number;
  usage: TokenUsage | null;
  model: string;
  provider: System2Provider;
  finishReason?: string;
  completionAttempts?: number;
  timedOutAttempts?: number;
}

export interface System2Client {
  readonly provider: System2Provider;
  readonly modelName: string;
  readonly isConfigured: boolean;
  complete(messages: LlmMessage[], opts?: CompletionOptions): Promise<System2Response>;
}

export function extractJsonObject<T = Record<string, unknown>>(raw: string): T {
  const trimmed = raw.trim();
  // Strip optional markdown code fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    // Fallback: locate first '{' and last '}'
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1)) as T;
    }
    throw new Error(`Unable to parse JSON from System 2 output: ${trimmed.slice(0, 240)}`);
  }
}

function isReasoningOpenAiModel(modelOrDeployment: string): boolean {
  return /(^|[-_/])(o1|o3|o4|gpt-5|gpt-6)/i.test(modelOrDeployment);
}

class AzureFoundrySystem2Client implements System2Client {
  readonly provider: System2Provider = 'azure-foundry';
  private cachedEntraToken: { token: string; expiresAt: number } | null = null;

  constructor(
    private readonly cfg: AppConfig['system2'],
    private readonly signal?: AbortSignal,
    private readonly onThrottle?: () => void,
    private readonly meter?: ModelRequestMeter,
  ) {}

  get modelName(): string {
    return this.cfg.azureFoundry.deployment;
  }

  get isConfigured(): boolean {
    const f = this.cfg.azureFoundry;
    return Boolean(f.endpoint && f.deployment && (f.apiKey || f.authMode === 'entra'));
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const f = this.cfg.azureFoundry;
    if (f.authMode === 'api-key' && f.apiKey) {
      return { 'api-key': f.apiKey };
    }
    if (this.cachedEntraToken && Date.now() < this.cachedEntraToken.expiresAt - 60_000) {
      return { Authorization: `Bearer ${this.cachedEntraToken.token}` };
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
    return { Authorization: `Bearer ${parsed.token}` };
  }

  private buildUrl(): string {
    const f = this.cfg.azureFoundry;
    const base = f.endpoint.replace(/\/+$/, '');
    if (f.apiMode === 'models') {
      return `${base}/models/chat/completions?api-version=${encodeURIComponent(f.apiVersion)}`;
    }
    if (f.apiMode === 'azure-deployment') {
      return `${base}/openai/deployments/${encodeURIComponent(f.deployment)}/chat/completions?api-version=${encodeURIComponent(f.apiVersion)}`;
    }
    // Default 'auto' and 'openai-v1': unified Foundry OpenAI v1 endpoint works for both OpenAI & DeepSeek deployments!
    return `${base}/openai/v1/chat/completions`;
  }

  async complete(
    messages: LlmMessage[],
    opts?: CompletionOptions,
  ): Promise<System2Response> {
    if (!this.isConfigured) {
      throw new Error('Azure Foundry System 2 is not configured');
    }

    const deployment = this.cfg.azureFoundry.deployment;
    const reasoningModel = isReasoningOpenAiModel(deployment);
    // Reasoning models spend hidden tokens before the JSON; small caps return finish_reason=length with empty text.
    const maxTok = reasoningModel
      ? Math.max(AZURE_REASONING_MIN_TOKENS, opts?.maxTokens ?? 0, this.cfg.maxTokens)
      : opts?.maxTokens ?? this.cfg.maxTokens;

    const body: Record<string, unknown> = {
      model: deployment,
      messages,
    };

    if (reasoningModel) {
      body.max_completion_tokens = maxTok;
      if (this.cfg.reasoningEffort && this.cfg.reasoningEffort !== 'default') {
        body.reasoning_effort = this.cfg.reasoningEffort;
      }
    } else {
      body.max_tokens = maxTok;
      body.temperature = this.cfg.temperature;
    }

    if (opts?.jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const headers = await this.getAuthHeaders();
    const started = performance.now();
    const request = {
      url: this.buildUrl(),
      headers,
      body,
      timeoutMs: this.cfg.timeoutMs,
      signal: this.signal,
      provider: this.provider,
      fallbackModel: deployment,
      onThrottle: this.onThrottle,
      meter: this.meter,
    };
    const first = await callOpenAiStyleEndpoint(request);
    if (first.finishReason !== 'length' || (first.text.trim() && !opts?.jsonMode)) return first;
    // One retry with a doubled budget, mirroring the DeepSeek recovery path.
    const retryBody = { ...body, [reasoningModel ? 'max_completion_tokens' : 'max_tokens']: maxTok * 2 };
    const retry = await callOpenAiStyleEndpoint({ ...request, body: retryBody });
    const usage = first.usage && retry.usage ? {
      inputTokens: first.usage.inputTokens + retry.usage.inputTokens,
      outputTokens: first.usage.outputTokens + retry.usage.outputTokens,
      cachedInputTokens: first.usage.cachedInputTokens === undefined || retry.usage.cachedInputTokens === undefined
        ? undefined : first.usage.cachedInputTokens + retry.usage.cachedInputTokens,
    } : retry.usage ?? first.usage;
    return { ...retry, usage, completionAttempts: 2, latencyMs: Math.round(performance.now() - started) };
  }
}

export const AZURE_REASONING_MIN_TOKENS = 4096;

class OpenAiCompatibleSystem2Client implements System2Client {
  constructor(
    readonly provider: System2Provider,
    private readonly baseUrl: string,
    private readonly apiKey: string,
    readonly modelName: string,
    private readonly timeoutMs: number,
    private readonly maxTokens: number,
    private readonly temperature: number,
    private readonly signal?: AbortSignal,
    private readonly onThrottle?: () => void,
    private readonly reasoningEffort?: string,
    private readonly meter?: ModelRequestMeter,
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.modelName);
  }

  async complete(
    messages: LlmMessage[],
    opts?: CompletionOptions,
  ): Promise<System2Response> {
    if (!this.isConfigured) {
      throw new Error(`${this.provider} System 2 provider is not configured (check API key/baseURL/model)`);
    }

    const url = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
    const isReasoner = /reasoner|r1/i.test(this.modelName);
    const deepseek = this.provider === 'deepseek';
    const officialThinkingModel = deepseek && /^(?:deepseek-flash|deepseek-v4-pro)$/i.test(this.modelName);
    const quick = Boolean(officialThinkingModel && opts?.quick);
    const reasoning = !quick && (isReasoner || deepseek && !/^deepseek-chat$/i.test(this.modelName));
    const maxTokens = deepseek && reasoning
      ? Math.max(this.maxTokens, opts?.maxTokens ?? 0, DEEPSEEK_THINKING_MIN_TOKENS)
      : opts?.maxTokens ?? this.maxTokens;

    const body: Record<string, unknown> = {
      model: this.modelName,
      messages,
      max_tokens: maxTokens,
    };
    if (!isReasoner && !deepseek) {
      body.temperature = this.temperature;
    }
    if (quick) {
      body.thinking = { type: 'disabled' };
    } else if (officialThinkingModel && this.reasoningEffort && /^(minimal|low|medium|high|xhigh|max|ultra)$/.test(this.reasoningEffort)) {
      body.reasoning_effort = this.reasoningEffort;
    }
    if (opts?.jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const started = performance.now();
    const request = {
      url,
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body,
      timeoutMs: deepseek && reasoning ? Math.max(this.timeoutMs, DEEPSEEK_THINKING_MIN_TIMEOUT_MS) : this.timeoutMs,
      signal: this.signal,
      provider: this.provider,
      fallbackModel: this.modelName,
      onThrottle: this.onThrottle,
      meter: this.meter,
    };
    let first: System2Response | undefined;
    try {
      first = await callOpenAiStyleEndpoint(request);
    } catch (error) {
      this.signal?.throwIfAborted();
      if (!deepseek || !reasoning || !isTimeout(error)) throw error;
    }
    if (first && (!deepseek || quick || first.finishReason !== 'length' || (first.text && !opts?.jsonMode))) return first;

    const retryBody: Record<string, unknown> = { ...body, max_tokens: officialThinkingModel ? maxTokens : maxTokens * 2 };
    if (officialThinkingModel) {
      delete retryBody.reasoning_effort;
      retryBody.thinking = { type: 'disabled' };
    }
    try {
      const retry = await callOpenAiStyleEndpoint({ ...request, body: retryBody, timeoutMs: Math.min(this.timeoutMs, DEEPSEEK_RECOVERY_TIMEOUT_MS) });
      const usage = !first ? retry.usage : first.usage && retry.usage ? {
        inputTokens: first.usage.inputTokens + retry.usage.inputTokens,
        outputTokens: first.usage.outputTokens + retry.usage.outputTokens,
        cachedInputTokens: first.usage.cachedInputTokens === undefined || retry.usage.cachedInputTokens === undefined
          ? undefined : first.usage.cachedInputTokens + retry.usage.cachedInputTokens,
      } : null;
      return { ...retry, usage, completionAttempts: 2, timedOutAttempts: first ? 0 : 1, latencyMs: Math.round(performance.now() - started) };
    } catch (error) {
      this.signal?.throwIfAborted();
      const timedOut = isTimeout(error);
      if (!first && !timedOut) throw error;
      console.warn('[System2] DeepSeek recovery request failed:', error instanceof Error ? error.message : String(error));
      return {
        ...(first ?? { text: '', usage: null, model: this.modelName, provider: this.provider, finishReason: 'timeout' }),
        completionAttempts: 2,
        timedOutAttempts: Number(!first) + Number(timedOut),
        latencyMs: Math.round(performance.now() - started),
      };
    }
  }
}

class GeminiSystem2Client implements System2Client {
  readonly provider: System2Provider = 'gemini';

  constructor(private readonly cfg: AppConfig['system2'], private readonly signal?: AbortSignal) {}

  get modelName(): string {
    return this.cfg.gemini.model;
  }

  get isConfigured(): boolean {
    return Boolean(this.cfg.gemini.apiKey && this.cfg.gemini.model);
  }

  async complete(
    messages: LlmMessage[],
    opts?: { jsonMode?: boolean; maxTokens?: number },
  ): Promise<System2Response> {
    if (!this.isConfigured) {
      throw new Error('Google Gemini System 2 is not configured (set GEMINI_API_KEY and GEMINI_MODEL)');
    }

    const systemParts = messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        maxOutputTokens: opts?.maxTokens ?? this.cfg.maxTokens,
        temperature: this.cfg.temperature,
        ...(opts?.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    };
    if (systemParts.length > 0) {
      body.systemInstruction = { parts: systemParts };
    }

    const url = `${this.cfg.gemini.baseUrl}/models/${encodeURIComponent(this.cfg.gemini.model)}:generateContent`;
    return withHttpRetries(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.cfg.gemini.apiKey,
      },
      body: JSON.stringify(body),
    }, this.cfg.timeoutMs, this.signal, async (res, latencyMs) => {
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join('')
          .trim() ?? '';
      return {
        text,
        latencyMs,
        usage: data.usageMetadata
          ? {
              inputTokens: data.usageMetadata.promptTokenCount ?? 0,
              outputTokens: data.usageMetadata.candidatesTokenCount ?? 0,
            }
          : null,
        model: this.cfg.gemini.model,
        provider: this.provider,
      };
    });
  }
}

async function callOpenAiStyleEndpoint(params: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
  provider: System2Provider;
  fallbackModel: string;
  onThrottle?: () => void;
  meter?: ModelRequestMeter;
}): Promise<System2Response> {
  return withHttpRetries(params.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...params.headers,
    },
    body: JSON.stringify(params.body),
  }, params.timeoutMs, params.signal, async (res, latencyMs) => {
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`${params.provider} HTTP ${res.status}: ${errBody.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_cache_hit_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        input_tokens_details?: { cached_tokens?: number };
      };
    };
    const content = data.choices?.[0]?.message?.content?.trim() ?? '';
    const text = params.provider === 'deepseek' ? content.replace(/^<think>[\s\S]*?<\/think>\s*/i, '') : content;
    return {
      text,
      latencyMs,
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens ?? 0,
            outputTokens: data.usage.completion_tokens ?? 0,
            cachedInputTokens: (params.provider === 'deepseek' ? data.usage.prompt_cache_hit_tokens : undefined)
              ?? data.usage.prompt_tokens_details?.cached_tokens ?? data.usage.input_tokens_details?.cached_tokens,
          }
        : null,
      model: data.model || params.fallbackModel,
      provider: params.provider,
      finishReason: data.choices?.[0]?.finish_reason,
    };
  }, params.onThrottle, params.meter ? {
    meter: params.meter, maxOutput: Number(params.body.max_completion_tokens ?? params.body.max_tokens),
    usage: (result) => result.usage,
  } : undefined);
}

export function createSystem2Client(cfg: AppConfig['system2'], signal?: AbortSignal, onThrottle?: () => void, meter?: ModelRequestMeter): System2Client {
  switch (cfg.provider) {
    case 'deepseek':
      return new OpenAiCompatibleSystem2Client(
        'deepseek',
        cfg.deepseek.baseUrl,
        cfg.deepseek.apiKey,
        cfg.deepseek.model,
        cfg.timeoutMs,
        cfg.maxTokens,
        cfg.temperature,
        signal,
        onThrottle,
        cfg.reasoningEffort,
        meter,
      );
    case 'gemini':
      return new GeminiSystem2Client(cfg, signal);
    case 'openai-compatible':
      return new OpenAiCompatibleSystem2Client(
        'openai-compatible',
        cfg.openaiCompatible.baseUrl,
        cfg.openaiCompatible.apiKey,
        cfg.openaiCompatible.model,
        cfg.timeoutMs,
        cfg.maxTokens,
        cfg.temperature,
        signal,
      );
    case 'azure-foundry':
    default:
      return new AzureFoundrySystem2Client(cfg, signal, onThrottle, meter);
  }
}
