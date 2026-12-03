import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSystem2Client } from '../src/brain/systemTwoClient.js';
import { loadConfig } from '../src/config.js';

function createTerraClient(timeoutMs = 10_000, signal?: AbortSignal, onThrottle?: () => void) {
  const config = loadConfig().system2;
  return createSystem2Client({
    ...config,
    provider: 'azure-foundry',
    timeoutMs,
    azureFoundry: {
      ...config.azureFoundry,
      endpoint: 'https://foundry.example',
      deployment: 'terra',
      authMode: 'api-key',
      apiKey: 'mock-key',
    },
  }, signal, onThrottle);
}

const messages = [{ role: 'user' as const, content: 'Choose an action' }];
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const now = Date.parse('2026-01-01T00:00:00Z');

test('DeepSeek retries a throttle, uses only final JSON, and counts native cache hits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.temperature, undefined);
    assert.equal(body.max_tokens, 4096);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    return ++attempts === 1 ? new Response('rate limited', { status: 429, headers: { 'Retry-After': '1' } })
      : Response.json({
        model: 'deepseek-flash',
        choices: [{ message: { reasoning_content: 'not an answer', content: '<think>ignore</think> {"choice_index":1}' } }],
        usage: { prompt_tokens: 80, completion_tokens: 16, prompt_cache_hit_tokens: 60 },
      });
  });
  const cfg = loadConfig().system2;
  let throttled = 0;
  const client = createSystem2Client({
    ...cfg, provider: 'deepseek', reasoningEffort: 'low', maxTokens: 1600, timeoutMs: 10_000,
    deepseek: { baseUrl: 'https://deepseek.example/v1', apiKey: 'mock-key', model: 'deepseek-flash' },
  }, undefined, () => throttled++);
  const completion = client.complete(messages, { jsonMode: true, maxTokens: 500 });
  void completion.catch(() => undefined);
  await flush();
  t.mock.timers.tick(1000);
  assert.equal((await completion).text, '{"choice_index":1}');
  assert.deepEqual((await completion).usage, { inputTokens: 80, outputTokens: 16, cachedInputTokens: 60 });
  assert.equal(attempts, 2);
  assert.equal(throttled, 1);
});

test('DeepSeek retries a length-truncated JSON reply once without thinking and bills both completions', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.max_tokens, 4096);
    if (++attempts === 1) {
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.thinking, undefined);
      return Response.json({
        choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'not final JSON' } }],
        usage: { prompt_tokens: 80, prompt_cache_hit_tokens: 0, completion_tokens: 4096 },
      });
    }
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.equal(body.reasoning_effort, undefined);
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '{"choice_index":2}' } }],
      usage: { prompt_tokens: 80, prompt_cache_hit_tokens: 64, completion_tokens: 10 },
    });
  });
  const cfg = loadConfig().system2;
  const client = createSystem2Client({
    ...cfg, provider: 'deepseek', reasoningEffort: 'low', maxTokens: 1600, timeoutMs: 10_000,
    deepseek: { baseUrl: 'https://deepseek.example/v1', apiKey: 'mock-key', model: 'deepseek-flash' },
  });
  const result = await client.complete(messages, { jsonMode: true });
  assert.equal(attempts, 2);
  assert.equal(result.completionAttempts, 2);
  assert.equal(result.finishReason, 'stop');
  assert.equal(result.text, '{"choice_index":2}');
  assert.deepEqual(result.usage, { inputTokens: 160, outputTokens: 4106, cachedInputTokens: 64 });
});

test('a DeepSeek thinking timeout recovers without thinking; caller cancellation does not retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const signals: AbortSignal[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const signal = init.signal!;
    signals.push(signal);
    attempts++;
    if (body.thinking?.type === 'disabled') {
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"choice_index":2}' } }],
        usage: { prompt_tokens: 80, prompt_cache_hit_tokens: 64, completion_tokens: 10 },
      });
    }
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const cfg = loadConfig().system2;
  const client = (signal?: AbortSignal) => createSystem2Client({
    ...cfg, provider: 'deepseek', reasoningEffort: 'low', maxTokens: 1600, timeoutMs: 45_000,
    deepseek: { baseUrl: 'https://deepseek.example/v1', apiKey: 'mock-key', model: 'deepseek-flash' },
  }, signal);
  const completion = client().complete(messages, { jsonMode: true });
  void completion.catch(() => undefined);
  t.mock.timers.tick(59_999);
  await flush();
  assert.equal(attempts, 1);
  assert.equal(signals[0].aborted, false);
  t.mock.timers.tick(1);
  const result = await completion;
  assert.equal(attempts, 2);
  assert.equal(result.timedOutAttempts, 1);
  assert.equal(result.text, '{"choice_index":2}');
  assert.equal(result.usage?.cachedInputTokens, 64);

  const parent = new AbortController();
  const cancelled = client(parent.signal).complete(messages);
  parent.abort(new DOMException('caller stopped', 'AbortError'));
  await assert.rejects(cancelled, /caller stopped/);
  assert.equal(attempts, 3);
});

for (const headers of [
  { 'Retry-After': '1' },
  { 'Retry-After': new Date(now + 1000).toUTCString() },
]) {
  test(`Terra honors Retry-After ${headers['Retry-After']} and returns successful usage`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
    let attempts = 0;
    t.mock.method(globalThis, 'fetch', async () => ++attempts === 1
      ? new Response('rate limited', { status: 429, headers })
      : Response.json({
          model: 'terra-version',
          choices: [{ message: { content: ' action ' } }],
          usage: { prompt_tokens: 40, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 25 } },
        }));

    let throttles = 0;
    const completion = createTerraClient(undefined, undefined, () => throttles++).complete(messages);
    void completion.catch(() => undefined);
    await flush();
    t.mock.timers.tick(999);
    await flush();
    assert.equal(attempts, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(attempts, 2);
    const result = await completion;
    assert.equal(throttles, 1);
    assert.deepEqual(result.usage, { inputTokens: 40, outputTokens: 3, cachedInputTokens: 25 });
    assert.equal(result.text, 'action');
    assert.equal(result.model, 'terra-version');
  });
}

test('backs off exponentially on 5xx, then reports the final error after two retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    return new Response(`attempt ${attempts}`, { status: 503 });
  });

  const failure = assert.rejects(createTerraClient().complete(messages), /HTTP 503: attempt 3/);
  // Keep the rejection observed while advancing the clock and checking intermediate attempts.
  void failure.catch(() => undefined);
  await flush();
  t.mock.timers.tick(499);
  await flush();
  assert.equal(attempts, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(attempts, 2);
  t.mock.timers.tick(999);
  await flush();
  assert.equal(attempts, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(attempts, 3);
  await failure;
});

test('does not retry a hard HTTP failure even with Retry-After', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('invalid credentials', {
    status: 401,
    headers: { 'Retry-After': '0' },
  }));
  await assert.rejects(createTerraClient().complete(messages), /HTTP 401: invalid credentials/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('returns the original HTTP failure when Retry-After cannot fit in the timeout', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('too busy', {
    status: 429,
    headers: { 'x-ms-retry-after-ms': '20000' },
  }));
  await assert.rejects(createTerraClient().complete(messages), /HTTP 429: too busy/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('the original timeout still stops an in-flight retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (++attempts === 1) return new Response('unavailable', { status: 500 });
    const signal = init.signal!;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });

  const failure = assert.rejects(createTerraClient(1200).complete(messages), { name: 'AbortError' });
  void failure.catch(() => undefined);
  await flush();
  t.mock.timers.tick(500);
  await flush();
  assert.equal(attempts, 2);
  t.mock.timers.tick(700);
  await failure;
});

test('the caller deadline interrupts backoff without another request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadline = new AbortController();
  const reason = new Error('campaign deadline reached');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const failure = assert.rejects(createTerraClient(10_000, deadline.signal).complete(messages), reason);
  void failure.catch(() => undefined);
  await flush();
  deadline.abort(reason);
  await failure;
  t.mock.timers.tick(500);
  await flush();
  assert.equal(fetch.mock.callCount(), 1);
});

test('Azure gpt-6 Terra gets >=4096 completion tokens and retries a length-truncated empty JSON reply once', async (t) => {
  const budgets: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    budgets.push(body.max_completion_tokens);
    return budgets.length === 1
      ? Response.json({ choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { prompt_tokens: 50, completion_tokens: 4096 } })
      : Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"choice_index":3,"reason_en":"ok"}' } }], usage: { prompt_tokens: 50, completion_tokens: 900 } });
  });
  const config = loadConfig().system2;
  const client = createSystem2Client({
    ...config, provider: 'azure-foundry', maxTokens: 1600, reasoningEffort: 'medium', timeoutMs: 10_000,
    azureFoundry: { ...config.azureFoundry, endpoint: 'https://foundry.example', deployment: 'arkham-gpt-6-1-terra', authMode: 'api-key', apiKey: 'mock-key' },
  });
  const res = await client.complete(messages, { jsonMode: true, maxTokens: 500 });
  assert.deepEqual(budgets, [4096, 8192]);
  assert.equal(res.text, '{"choice_index":3,"reason_en":"ok"}');
  assert.equal(res.completionAttempts, 2);
  assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 4996, cachedInputTokens: undefined });
});
