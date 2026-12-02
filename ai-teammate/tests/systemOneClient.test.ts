import test from 'node:test';
import assert from 'node:assert/strict';
import { SystemOneClient } from '../src/brain/systemOneClient.js';

test('System One retries a 429 with the same request and records the throttle', async (t) => {
  let responses = 0;
  let throttles = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => ++responses === 1
    ? new Response('throttled', { status: 429, headers: { 'retry-after-ms': '1' } })
    : Response.json({ answers: { best_choice: { choice: 'opt_0', confidence: 0.9 } } }));
  const client = new SystemOneClient({
    enabled: true, endpoint: 'https://example.test', deployment: 'decision', apiKey: 'test',
    authMode: 'api-key', confidenceThreshold: 0.72, escalateNoulThreshold: 0.65, timeoutMs: 2000,
  }, undefined, () => { throttles++; });
  const result = await client.evaluateChoice({
    compactStateEn: 'Study', tacticalMemoryCompact: '', promptEn: 'Choose',
    options: [{ answerIndex: 4, labelEn: 'Investigate', labelZh: 'Investigate', kind: 'action', rawTag: 'AbilityLabel' }],
  });
  assert.equal(result.chosenAnswerIndex, 4);
  assert.equal(throttles, 1);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(fetch.mock.calls[0].arguments, fetch.mock.calls[1].arguments);
});
