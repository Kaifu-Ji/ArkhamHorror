import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { replaceFile } from './data/replaceFile.js';

export function claimRunner(resource: string) {
  const dir = `${resource}.owners`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const marker = path.join(dir, String(process.pid));
  closeSync(openSync(marker, 'wx', 0o600));
  const release = () => unlinkSync(marker);
  try {
    for (const owner of readdirSync(dir)) {
      if (owner === String(process.pid) || !/^[1-9]\d*$/.test(owner)) continue;
      try {
        process.kill(Number(owner), 0);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') continue;
        throw error;
      }
      throw new Error(`Runner PID ${owner} holds ${path.basename(resource)}`);
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

export function writeCheckpoint(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  replaceFile(tmp, file);
}

export function readEvents<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  // Only ignore an unterminated record: the process may have died while appending.
  lines.pop();
  return lines.filter(Boolean).map((line) => JSON.parse(line) as T);
}

interface BudgetState {
  known: number;
  uncertain: number;
  pending: number;
  cap: number;
  runs: string[];
  retired?: Array<{ id: string; gameId: string; at: string }>;
}

export function openCampaignBudget(file: string, maxUsd: number) {
  const cap = Math.floor(maxUsd * 1e6);
  if (!Number.isSafeInteger(cap) || cap <= 0 || cap > 10e6) throw new Error('Budget must be between US$0.000001 and US$10');
  const state: BudgetState = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { known: 0, uncertain: 0, pending: 0, cap, runs: [] };
  if (![state.known, state.uncertain, state.pending].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      state.cap !== cap || !Array.isArray(state.runs) || state.runs.some((id) => typeof id !== 'string') ||
      new Set(state.runs).size !== state.runs.length ||
      (state.retired !== undefined && (!Array.isArray(state.retired) || state.retired.length > 2 ||
        state.retired.some((entry) => !entry || !state.runs.includes(entry.id) ||
          typeof entry.gameId !== 'string' || typeof entry.at !== 'string') ||
        new Set(state.retired.map((entry) => entry.id)).size !== state.retired.length))) {
    throw new Error('Invalid budget checkpoint');
  }
  const save = () => writeCheckpoint(file, state);
  state.uncertain += state.pending;
  state.pending = 0;
  save();
  return {
    startRun(id: string, limit: number, minRemainingUsd: number) {
      if (state.retired?.some((entry) => entry.id === id)) throw new Error('Retired campaign cannot resume');
      if (state.runs.includes(id)) return;
      if (state.runs.length - (state.retired?.length ?? 0) >= limit) throw new Error(`Campaign start cap of ${limit} reached`);
      if (!Number.isFinite(minRemainingUsd) || minRemainingUsd < 0 ||
          state.known + state.uncertain + state.pending >= cap ||
          state.known + state.uncertain + state.pending + Math.ceil(minRemainingUsd * 1e6) > cap) {
        throw new Error('API budget cap: insufficient balance for a new campaign');
      }
      state.runs.push(id);
      save();
    },
    retireRun(id: string, gameId: string) {
      if (!state.runs.includes(id)) throw new Error('Retired campaign must already belong to this budget');
      const retired = state.retired ??= [];
      if (retired.some((entry) => entry.id === id && entry.gameId === gameId)) return;
      if (retired.length >= 2 || retired.some((entry) => entry.id === id || entry.gameId === gameId)) {
        throw new Error('Replacement allowance exhausted or conflicting retirement');
      }
      retired.push({ id, gameId, at: new Date().toISOString() });
      save();
    },
    reserve(maxMicros: number) {
      if (!Number.isSafeInteger(maxMicros) || maxMicros <= 0 || state.pending) throw new Error('Invalid or overlapping budget reservation');
      if (state.known + state.uncertain + maxMicros > cap) throw new Error('API budget cap: insufficient balance for next request');
      state.pending = maxMicros;
      save();
      return (knownMicros: number | null) => {
        if (knownMicros === null) state.uncertain += maxMicros;
        else state.known += knownMicros;
        state.pending = 0;
        save();
        if (state.known + state.uncertain > cap) throw new Error('API budget overrun: provider exceeded reserved usage');
      };
    },
    get totals() {
      return { authorizedUsd: state.known / 1e6, uncertainUsd: (state.uncertain + state.pending) / 1e6, capUsd: cap / 1e6,
        runs: state.runs.length, retiredRuns: state.retired?.length ?? 0 };
    },
  };
}
