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
