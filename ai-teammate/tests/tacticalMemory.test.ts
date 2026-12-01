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
    store1.setDeckPlaybook('game-42', '罗兰负责近战清怪与护卫，黛西主拿线索推进场景。', '快速清空书房进入走廊');
    store1.setActiveTurnPlan('game-42', '1. 打出大砍刀 2. 调查书房 3. 移动至走廊', 1);
    store1.addAgreement('game-42', '优先保护黛西，先清同地点敌人', '先帮我清怪');
    // Duplicate agreement should deduplicate
    store1.addAgreement('game-42', '优先保护黛西，先清同地点敌人', '先帮我清怪');
    store1.appendChat('game-42', 'user', '先帮我清怪');
    store1.appendChat('game-42', 'assistant', '收到，我马上解决它！', { tier: 'L2' });

    // Reload from disk in a fresh store instance
    const store2 = new TacticalMemoryStore(dir);
    const loaded = store2.getOrCreate('game-42');
    assert.equal(loaded.scenarioName, '聚集地');
    assert.equal(loaded.scenarioGoal, '快速清空书房进入走廊');
    assert.match(loaded.deckPlaybook, /罗兰负责近战清怪/);
    assert.equal(loaded.agreements.filter((a) => a.active).length, 1);
    assert.equal(loaded.chatHistory.length, 2);

    const promptText = store2.formatForPrompt('game-42', false);
    assert.match(promptText, /优先保护黛西/);
    assert.match(promptText, /打出大砍刀/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
