import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type System2Provider = 'azure-foundry' | 'deepseek' | 'gemini' | 'openai-compatible';

export interface AppConfig {
  port: number;
  host: string;
  arkhamBaseUrl: string;
  arkhamWsBaseUrl: string;
  botUsername: string;
  botEmail: string;
  botPassword: string;
  cardsEnPath: string;
  localesEnDir: string;
  cardsZhPath: string;
  localesZhDir: string;
  dataDir: string;
  actionDelayMs: number;
  l0ActionDelayMs: number;
  mirrorChatToGameLog: boolean;
  coachRulesEnabled: boolean;
  /** Live play routing: 'full' (L0 -> L1 -> English L2, engine fallback), 'hybrid' (engine + key-point L2) or 'heuristic' (engine only). */
  decisionMode: 'full' | 'hybrid' | 'heuristic';

  system1: {
    enabled: boolean;
    endpoint: string;
    deployment: string;
    apiKey: string;
    authMode: 'api-key' | 'entra';
    confidenceThreshold: number;
    escalateNoulThreshold: number;
    timeoutMs: number;
  };

  system2: {
    provider: System2Provider;
    timeoutMs: number;
    maxTokens: number;
    temperature: number;
    reasoningEffort: string;
    azureFoundry: {
      endpoint: string;
      apiKey: string;
      authMode: 'api-key' | 'entra';
      deployment: string;
      apiMode: 'auto' | 'openai-v1' | 'models' | 'azure-deployment';
      apiVersion: string;
    };
    deepseek: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
    gemini: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
    openaiCompatible: {
      baseUrl: string;
      apiKey: string;
      model: string;
    };
  };
}

function loadDotEnvIfPresent(): void {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '../../.env'),
    path.resolve(__dirname, '../../../.env'),
  ];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const raw = fs.readFileSync(envPath, 'utf8');
    const values = new Map<string, string>();
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      values.set(key, val);
    }
    for (const [key, val] of values) if (process.env[key] === undefined) process.env[key] = val;
    break;
  }
}

function defaultRepoPath(relativeFromRoot: string): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), relativeFromRoot),
    path.resolve(__dirname, '../..', relativeFromRoot),
    path.resolve(__dirname, '../../..', relativeFromRoot),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[candidates.length - 1];
}

function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function parseNum(v: string | undefined, fallback: number): number {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(): AppConfig {
  loadDotEnvIfPresent();

  const arkhamBaseUrl = (process.env.ARKHAM_BACKEND_URL || 'http://web:3000').replace(/\/+$/, '');
  const arkhamWsBaseUrl = (
    process.env.ARKHAM_WS_URL ||
    arkhamBaseUrl.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')
  ).replace(/\/+$/, '');

  const foundryEndpoint = (
    process.env.AZURE_FOUNDRY_ENDPOINT ||
    process.env.SYSTEM1_ENDPOINT ||
    ''
  ).replace(/\/+$/, '');
  const foundryApiKey =
    process.env.AZURE_FOUNDRY_API_KEY ||
    process.env.SYSTEM1_API_KEY ||
    '';

  const rawProvider = (process.env.SYSTEM2_PROVIDER || 'azure-foundry').toLowerCase();
  const provider: System2Provider =
    rawProvider === 'deepseek' ||
    rawProvider === 'gemini' ||
    rawProvider === 'openai-compatible'
      ? rawProvider
      : 'azure-foundry';

  const s1AuthMode = (process.env.SYSTEM1_AUTH_MODE || (foundryApiKey ? 'api-key' : 'entra')) === 'entra'
    ? 'entra'
    : 'api-key';
  const s2AuthMode = (process.env.AZURE_FOUNDRY_AUTH_MODE || s1AuthMode) === 'entra'
    ? 'entra'
    : 'api-key';

  const apiModeRaw = (process.env.AZURE_FOUNDRY_API_MODE || 'auto').toLowerCase();
  const apiMode =
    apiModeRaw === 'openai-v1' || apiModeRaw === 'models' || apiModeRaw === 'azure-deployment'
      ? apiModeRaw
      : 'auto';

  return {
    port: parseNum(process.env.AI_TEAMMATE_PORT || process.env.PORT, 3100),
    host: process.env.AI_TEAMMATE_HOST || '0.0.0.0',
    arkhamBaseUrl,
    arkhamWsBaseUrl,
    botUsername: process.env.AI_BOT_USERNAME || 'arkham_ai_teammate',
    botEmail: process.env.AI_BOT_EMAIL || 'ai-teammate@local.arkham',
    botPassword: process.env.AI_BOT_PASSWORD || 'ArkhamLocalAI2026!',
    cardsEnPath: process.env.CARDS_EN_PATH || defaultRepoPath('frontend/public/cards_en.json'),
    localesEnDir: process.env.LOCALES_EN_DIR || defaultRepoPath('frontend/src/locales/en'),
    cardsZhPath: process.env.CARDS_ZH_PATH || defaultRepoPath('frontend/public/cards_zh-cn.json'),
    localesZhDir: process.env.LOCALES_ZH_DIR || defaultRepoPath('frontend/src/locales/zh-cn'),
    dataDir: process.env.AI_DATA_DIR || path.resolve(process.cwd(), 'data'),
    actionDelayMs: parseNum(process.env.AI_ACTION_DELAY_MS, 500),
    l0ActionDelayMs: parseNum(process.env.AI_L0_ACTION_DELAY_MS, 500),
    mirrorChatToGameLog: parseBool(process.env.AI_MIRROR_CHAT_TO_LOG, true),
    coachRulesEnabled: parseBool(process.env.AI_COACH_RULES_ENABLED, true),
    decisionMode: (['full', 'hybrid', 'heuristic'] as const).find((m) => m === process.env.AI_DECISION_MODE?.trim().toLowerCase()) ?? 'full',

    system1: {
      enabled: parseBool(process.env.SYSTEM1_ENABLED, Boolean(foundryEndpoint)),
      endpoint: (process.env.SYSTEM1_ENDPOINT || foundryEndpoint).replace(/\/+$/, ''),
      deployment: process.env.SYSTEM1_DEPLOYMENT || 'arkham-decision-1-1',
      apiKey: process.env.SYSTEM1_API_KEY || foundryApiKey,
      authMode: s1AuthMode,
      confidenceThreshold: parseNum(process.env.SYSTEM1_CONFIDENCE_THRESHOLD, 0.72),
      escalateNoulThreshold: parseNum(process.env.SYSTEM1_ESCALATE_NOUL_THRESHOLD, 0.65),
      timeoutMs: parseNum(process.env.SYSTEM1_TIMEOUT_MS, 15000),
    },

    system2: {
      provider,
      timeoutMs: parseNum(process.env.SYSTEM2_TIMEOUT_MS, 45000),
      maxTokens: parseNum(process.env.SYSTEM2_MAX_TOKENS, 1600),
      temperature: parseNum(process.env.SYSTEM2_TEMPERATURE, 0.3),
      reasoningEffort: process.env.SYSTEM2_REASONING_EFFORT || 'low',
      azureFoundry: {
        endpoint: (process.env.AZURE_FOUNDRY_S2_ENDPOINT || foundryEndpoint).replace(/\/+$/, ''),
        apiKey: process.env.AZURE_FOUNDRY_S2_API_KEY || foundryApiKey,
        authMode: s2AuthMode,
        deployment: process.env.AZURE_FOUNDRY_S2_DEPLOYMENT || 'arkham-gpt-6-1-terra',
        apiMode,
        apiVersion: process.env.AZURE_FOUNDRY_API_VERSION || '2024-05-01-preview',
      },
      deepseek: {
        baseUrl: (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
        apiKey: process.env.DEEPSEEK_API_KEY || '',
        model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
      },
      gemini: {
        baseUrl: (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
        apiKey: process.env.GEMINI_API_KEY || '',
        model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      },
      openaiCompatible: {
        baseUrl: (process.env.OPENAI_COMPAT_BASE_URL || '').replace(/\/+$/, ''),
        apiKey: process.env.OPENAI_COMPAT_API_KEY || '',
        model: process.env.OPENAI_COMPAT_MODEL || '',
      },
    },
  };
}
