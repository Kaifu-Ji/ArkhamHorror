import fs from 'node:fs';
import path from 'node:path';
import type { BrainTier, DecisionLogEntry, DecisionStatsSummary } from '../types/ai.js';

export class DecisionLogger {
  private readonly dir: string;
  private entriesByGame = new Map<string, DecisionLogEntry[]>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'logs');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  private filePath(gameId: string): string {
    const safe = gameId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.dir, `${safe}.jsonl`);
  }

  log(entry: DecisionLogEntry): void {
    const list = this.getEntries(entry.gameId);
    list.push(entry);
    if (list.length > 500) {
      list.splice(0, list.length - 500);
    }
    fs.appendFileSync(this.filePath(entry.gameId), `${JSON.stringify(entry)}\n`, 'utf8');
  }

  getEntries(gameId: string): DecisionLogEntry[] {
    let list = this.entriesByGame.get(gameId);
    if (list) return list;

    list = [];
    const fp = this.filePath(gameId);
    if (fs.existsSync(fp)) {
      const raw = fs.readFileSync(fp, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          list.push(JSON.parse(line) as DecisionLogEntry);
        } catch {
          // Skip partial line
        }
      }
      if (list.length > 500) list = list.slice(-500);
    }
    this.entriesByGame.set(gameId, list);
    return list;
  }

  getStats(gameId: string): DecisionStatsSummary {
    const list = this.getEntries(gameId);
    const byTier: Record<BrainTier, number> = { L0: 0, L1: 0, L2: 0 };
    const latencySum: Record<BrainTier, number> = { L0: 0, L1: 0, L2: 0 };
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let escalations = 0;

    for (const e of list) {
      byTier[e.tier] = (byTier[e.tier] ?? 0) + 1;
      latencySum[e.tier] = (latencySum[e.tier] ?? 0) + e.latencyMs;
      if (e.usage) {
        totalInputTokens += e.usage.inputTokens;
        totalOutputTokens += e.usage.outputTokens;
      }
      if (e.escalationReason) escalations++;
    }

    const avgLatencyMs: Record<BrainTier, number> = {
      L0: byTier.L0 ? Math.round(latencySum.L0 / byTier.L0) : 0,
      L1: byTier.L1 ? Math.round(latencySum.L1 / byTier.L1) : 0,
      L2: byTier.L2 ? Math.round(latencySum.L2 / byTier.L2) : 0,
    };

    return {
      totalDecisions: list.length,
      byTier,
      avgLatencyMs,
      totalInputTokens,
      totalOutputTokens,
      escalations,
    };
  }
}
