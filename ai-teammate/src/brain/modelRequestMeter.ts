import type { TokenUsage } from '../types/ai.js';

export type ModelRequestMeter = (body: string, maxOutputTokens: number) => (usage: TokenUsage | null) => void;

export async function meteredFetch<T>(
  url: string,
  request: RequestInit,
  maxOutputTokens: number,
  meter: ModelRequestMeter | undefined,
  consume: (response: Response) => Promise<T>,
  usage: (result: T) => TokenUsage | null,
): Promise<T> {
  const settle = meter?.(String(request.body), maxOutputTokens);
  let actual: TokenUsage | null = null;
  try {
    const response = await fetch(url, request);
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      actual = { inputTokens: 0, outputTokens: 0 };
    }
    const result = await consume(response);
    if (response.ok && settle) actual = usage(result);
    return result;
  } finally {
    settle?.(actual);
  }
}
