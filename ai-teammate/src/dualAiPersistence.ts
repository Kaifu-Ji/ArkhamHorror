import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const retryWait = new Int32Array(new SharedArrayBuffer(4));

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
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || attempt >= 7 || !(error instanceof Error) ||
          !('code' in error) || !['EPERM', 'EACCES', 'EBUSY'].some((code) => error.code === code)) throw error;
      // Windows file sharing can briefly block replacement when a reader opens the ledger.
      Atomics.wait(retryWait, 0, 0, 25 * (attempt + 1));
    }
  }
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
}

export function openCampaignBudget(file: string, maxUsd: number) {
  const cap = Math.floor(maxUsd * 1e6);
  if (!Number.isSafeInteger(cap) || cap <= 0 || cap > 10e6) throw new Error('Budget must be between US$0.000001 and US$10');
  const state: BudgetState = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { known: 0, uncertain: 0, pending: 0, cap, runs: [] };
  if (![state.known, state.uncertain, state.pending].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      state.cap !== cap || !Array.isArray(state.runs)) {
    throw new Error('Invalid budget checkpoint');
  }
  const save = () => writeCheckpoint(file, state);
  state.uncertain += state.pending;
  state.pending = 0;
  save();
  return {
    startRun(id: string, limit: number, minRemainingUsd: number) {
      if (state.runs.includes(id)) return;
      if (state.runs.length >= limit) throw new Error(`Campaign start cap of ${limit} reached`);
      if (!Number.isFinite(minRemainingUsd) || minRemainingUsd < 0 ||
          state.known + state.uncertain + state.pending >= cap ||
          state.known + state.uncertain + state.pending + Math.ceil(minRemainingUsd * 1e6) > cap) {
        throw new Error('API budget cap: insufficient balance for a new campaign');
      }
      state.runs.push(id);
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
      return { authorizedUsd: state.known / 1e6, uncertainUsd: (state.uncertain + state.pending) / 1e6, capUsd: cap / 1e6, runs: state.runs.length };
    },
  };
}
