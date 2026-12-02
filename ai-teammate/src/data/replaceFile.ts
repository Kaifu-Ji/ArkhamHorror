import { renameSync } from 'node:fs';

const retryWait = new Int32Array(new SharedArrayBuffer(4));

export function replaceFile(source: string, destination: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || attempt >= 7 || !(error instanceof Error) ||
          !('code' in error) || !['EPERM', 'EACCES', 'EBUSY'].some((code) => error.code === code)) throw error;
      // Another Windows handle can temporarily block atomic replacement.
      Atomics.wait(retryWait, 0, 0, 25 * (attempt + 1));
    }
  }
}
