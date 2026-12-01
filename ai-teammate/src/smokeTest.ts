import { loadConfig } from './config.js';
import { SystemOneClient } from './brain/systemOneClient.js';
import { createSystem2Client, extractJsonObject } from './brain/systemTwoClient.js';

async function main() {
  const cfg = loadConfig();
  const s1 = new SystemOneClient(cfg.system1);
  const s2 = createSystem2Client(cfg.system2);

  console.log('=== Smoke Test: System 1 (Microsoft-Decision-1.1) ===');
  if (!s1.isEnabled) {
    throw new Error('System 1 is not enabled in environment configuration');
  }
  const s1Res = await s1.evaluateChoice({
    compactStateEn:
      'Scenario: The Gathering | Phase: InvestigationPhase | Doom: 1 | AI (Roland Banks): Loc=Study(Shroud=2,Clues=2) Actions=3 HP=8/9 Sanity=4/5 Res=4 Clues=0 Skills(W/I/C/A)=3/3/5/2 Engaged=Ghoul Minion | Enemies: Ghoul Minion(F2/HP2/E2)',
    tacticalMemoryCompact: 'Protect Daisy, clear Ghoul Minion quickly.',
    promptEn: 'Investigation Phase action choice',
    options: [
      {
        answerIndex: 0,
        labelEn: '[Fight] Machete against Ghoul Minion (+1 combat, +1 damage -> 2 dmg kill, triggers Roland reaction for 1 clue)',
        labelZh: '用大砍刀攻击食尸鬼随从',
        kind: 'action',
        rawTag: 'AbilityLabel',
      },
      {
        answerIndex: 1,
        labelEn: '[Investigate] Study (triggers Attack of Opportunity from ready Ghoul Minion)',
        labelZh: '调查书房（触发借机攻击）',
        kind: 'action',
        rawTag: 'AbilityLabel',
      },
      {
        answerIndex: 2,
        labelEn: 'End Turn (wastes 3 remaining actions while engaged)',
        labelZh: '结束回合',
        kind: 'end_turn',
        rawTag: 'EndTurnButton',
      },
    ],
  });
  console.log(
    JSON.stringify(
      {
        model: s1Res.model,
        chosenAnswerIndex: s1Res.chosenAnswerIndex,
        confidence: Number(s1Res.confidence.toFixed(4)),
        riskScore: Number(s1Res.riskScore.toFixed(3)),
        escalateProbability: Number(s1Res.escalateProbability.toFixed(4)),
        latencyMs: s1Res.latencyMs,
        usage: s1Res.usage,
      },
      null,
      2,
    ),
  );
  if (s1Res.chosenAnswerIndex !== 0) {
    throw new Error(`Expected System 1 to choose 0 (Fight with Machete), got ${s1Res.chosenAnswerIndex}`);
  }

  console.log(`\n=== Smoke Test: System 2 (${s2.provider} / ${s2.modelName}) ===`);
  if (!s2.isConfigured) {
    throw new Error(`System 2 provider ${s2.provider} is not configured`);
  }
  const s2Res = await s2.complete(
    [
      {
        role: 'system',
        content:
          'You are a veteran Arkham Horror LCG cooperative AI teammate. State is English; respond in natural Chinese using Chinese card names from the glossary. Return strict JSON: {"choice_index": number, "reasoning_zh": string, "reply_zh": string}',
      },
      {
        role: 'user',
        content:
          'Board: Roland Banks at Study (Shroud 2, Clues 2), engaged with Ghoul Minion (Fight 2, HP 2, Deals 1D/1H). Partner Daisy Walker at Study. Glossary: Roland Banks = 罗兰·班克斯 | Daisy Walker = 黛西·沃克 | Study = 书房 | Ghoul Minion = 食尸鬼随从 | Machete = 大砍刀.\nPartner asks in Chinese: "别管线索了，你先帮我把这只食尸鬼随从清掉好吗？"\nOptions:\n[0] Fight Ghoul Minion with Machete\n[1] Investigate Study',
      },
    ],
    { jsonMode: true, maxTokens: 400 },
  );
  const parsed = extractJsonObject<{ choice_index: number; reasoning_zh: string; reply_zh: string }>(
    s2Res.text,
  );
  console.log(
    JSON.stringify(
      {
        provider: s2Res.provider,
        model: s2Res.model,
        latencyMs: s2Res.latencyMs,
        usage: s2Res.usage,
        parsed,
      },
      null,
      2,
    ),
  );
  if (parsed.choice_index !== 0) {
    throw new Error(`Expected System 2 to choose 0, got ${parsed.choice_index}`);
  }
  console.log('\nALL LIVE SMOKE TESTS PASSED!');
}

main().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
