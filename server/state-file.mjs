import { renameSync, writeFileSync } from 'node:fs';

const sleeper = new Int32Array(new SharedArrayBuffer(4));

// Keep publication synchronous. A brief Windows sharing conflict can block
// replacement of an existing snapshot. Retry only the atomic rename (75 ms
// total delay); never delete the previous snapshot or write it in place.
export function writeState(path, data) {
  const temp = path + '.tmp';
  writeFileSync(temp, JSON.stringify(data, null, 2));
  for (let ms = 5; ; ms *= 2) {
    try {
      return renameSync(temp, path);
    } catch (err) {
      if (process.platform !== 'win32' || ms > 40 || !['EPERM', 'EBUSY'].includes(err.code)) throw err;
      Atomics.wait(sleeper, 0, 0, ms);
    }
  }
}
