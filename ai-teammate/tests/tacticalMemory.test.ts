import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';

test('TacticalMemoryStore persists playbook, agreements, turn plan, and chat history across reloads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkham-mem-'));
  try {
    const store1 = new TacticalMemoryStore(dir);
    store1.updateIdentity('game-42', {
      scenarioName: '聚集地',
      aiInvestigatorCode: '01001',
      aiInvestigatorName: '罗兰·班克斯',
      partnerInvestigatorCode: '01002',
      partnerInvestigatorName: '黛西·沃克',
    });
    store1.setDeckPlaybook('game-42', 'Roland clears enemies and guards; Daisy gathers clues to advance.', 'Clear the Study quickly and reach the Hallway');
    store1.setActiveTurnPlan('game-42', '1. Play Machete 2. Investigate Study 3. Move to Hallway', 1);
    store1.addAgreement('game-42', 'Protect Daisy first; clear enemies at her location', '先帮我清怪');
    // Duplicate agreement should deduplicate
    store1.addAgreement('game-42', 'Protect Daisy first; clear enemies at her location', '先帮我清怪');
    store1.appendChat('game-42', 'user', '先帮我清怪');
    store1.appendChat('game-42', 'assistant', '收到，我马上解决它！', { tier: 'L2' });

    // Reload from disk in a fresh store instance
    const store2 = new TacticalMemoryStore(dir);
    const loaded = store2.getOrCreate('game-42');
    assert.equal(loaded.scenarioName, '聚集地');
    assert.equal(loaded.scenarioGoal, 'Clear the Study quickly and reach the Hallway');
    assert.match(loaded.deckPlaybook, /Roland clears enemies/);
    assert.equal(loaded.agreements.filter((a) => a.active).length, 1);
    assert.equal(loaded.chatHistory.length, 2);

    const promptText = store2.formatForPrompt('game-42', false);
    assert.deepEqual(store2.humanDirectives('game-42'), ['Protect Daisy first; clear enemies at her location']);
    assert.match(promptText, /Play Machete/);
    assert.ok(!/[\u3400-\u9fff]/.test(promptText), 'decision prompt memory is English-only');
    assert.match(store2.formatForPrompt('game-42', false, undefined, true, undefined, true), /## Recent chat[\s\S]*先帮我清怪/);
    // Decision-chain memory refuses CJK plans/playbooks; only human chat lines may carry Chinese.
    store2.setActiveTurnPlan('game-42', '1. 打出大砍刀', 1);
    store2.setDeckPlaybook('game-42', '罗兰负责近战');
    assert.match(store2.getOrCreate('game-42').activeTurnPlan, /Play Machete/);
    assert.match(store2.getOrCreate('game-42').deckPlaybook, /Roland clears enemies/);
    assert.ok(!/[\u3400-\u9fff]/.test(store2.formatForPrompt('game-42', false)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
