import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AppConfig, System2Provider } from '../config.js';
import type { TokenUsage } from '../types/ai.js';

const execFileAsync = promisify(execFile);

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface System2Response {
  text: string;
  latencyMs: number;
  usage: TokenUsage | null;
  model: string;
  provider: System2Provider;
}

export interface System2Client {
  readonly provider: System2Provider;
  readonly modelName: string;
  readonly isConfigured: boolean;
  complete(messages: LlmMessage[], opts?: { jsonMode?: boolean; maxTokens?: number }): Promise<System2Response>;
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

  constructor(private readonly cfg: AppConfig['system2'], private readonly signal?: AbortSignal) {}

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
    opts?: { jsonMode?: boolean; maxTokens?: number },
  ): Promise<System2Response> {
    if (!this.isConfigured) {
      throw new Error('Azure Foundry System 2 is not configured');
    }

    const deployment = this.cfg.azureFoundry.deployment;
    const maxTok = opts?.maxTokens ?? this.cfg.maxTokens;
    const reasoningModel = isReasoningOpenAiModel(deployment);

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
    return callOpenAiStyleEndpoint({
      url: this.buildUrl(),
      headers,
      body,
      timeoutMs: this.cfg.timeoutMs,
      signal: this.signal,
      provider: this.provider,
      fallbackModel: deployment,
    });
  }
}

class OpenAiCompatibleSystem2Client implements System2Client {
  constructor(
    readonly provider: System2Provider,
    private readonly baseUrl: string,
    private readonly apiKey: string,
    readonly modelName: string,
    private readonly timeoutMs: number,
    private readonly maxTokens: number,
    private readonly temperature: number,
  ) {}

  get isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.modelName);
  }

  async complete(
    messages: LlmMessage[],
    opts?: { jsonMode?: boolean; maxTokens?: number },
  ): Promise<System2Response> {
    if (!this.isConfigured) {
      throw new Error(`${this.provider} System 2 provider is not configured (check API key/baseURL/model)`);
    }

    const url = this.baseUrl.endsWith('/chat/completions')
      ? this.baseUrl
      : `${this.baseUrl}/chat/completions`;
    const isReasoner = /reasoner|r1/i.test(this.modelName);

    const body: Record<string, unknown> = {
      model: this.modelName,
      messages,
      max_tokens: opts?.maxTokens ?? this.maxTokens,
    };
    if (!isReasoner) {
      body.temperature = this.temperature;
    }
    if (opts?.jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    return callOpenAiStyleEndpoint({
      url,
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body,
      timeoutMs: this.timeoutMs,
      provider: this.provider,
      fallbackModel: this.modelName,
    });
  }
}

class GeminiSystem2Client implements System2Client {
  readonly provider: System2Provider = 'gemini';

  constructor(private readonly cfg: AppConfig['system2']) {}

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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    const t0 = performance.now();

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.cfg.gemini.apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const latencyMs = Math.round(performance.now() - t0);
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
    } finally {
      clearTimeout(timer);
    }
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
}): Promise<System2Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  const t0 = performance.now();

  try {
    const res = await fetch(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...params.headers,
      },
      body: JSON.stringify(params.body),
      signal: params.signal ? AbortSignal.any([controller.signal, params.signal]) : controller.signal,
    });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`${params.provider} HTTP ${res.status}: ${errBody.slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        input_tokens_details?: { cached_tokens?: number };
      };
    };
    const text = data.choices?.[0]?.message?.content?.trim() ?? '';
    return {
      text,
      latencyMs,
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens ?? 0,
            outputTokens: data.usage.completion_tokens ?? 0,
            cachedInputTokens: data.usage.prompt_tokens_details?.cached_tokens ?? data.usage.input_tokens_details?.cached_tokens,
          }
        : null,
      model: data.model || params.fallbackModel,
      provider: params.provider,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createSystem2Client(cfg: AppConfig['system2'], signal?: AbortSignal): System2Client {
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
      );
    case 'gemini':
      return new GeminiSystem2Client(cfg);
    case 'openai-compatible':
      return new OpenAiCompatibleSystem2Client(
        'openai-compatible',
        cfg.openaiCompatible.baseUrl,
        cfg.openaiCompatible.apiKey,
        cfg.openaiCompatible.model,
        cfg.timeoutMs,
        cfg.maxTokens,
        cfg.temperature,
      );
    case 'azure-foundry':
    default:
      return new AzureFoundrySystem2Client(cfg, signal);
  }
}
