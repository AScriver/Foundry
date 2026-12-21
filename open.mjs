import { execFile } from 'node:child_process';
import { join } from 'node:path';
const url = 'http://127.0.0.1:4319';
async function isRunning() {
  let response;
  try {
    response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(1800), redirect: 'manual' });
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return false;
    throw e;
  }
  const info = await response.json().catch(() => null);
  if (info?.app !== 'foundry-local' || info.version !== 1)
    throw new Error('Another application is using port 4319.');
  return true;
}
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Foundry requires Node.js 24 or newer.');
if (!(await isRunning())) {
  await import('./server/main.mjs');
  if (!(await isRunning())) throw new Error('Foundry could not start. Check port 4319.');
}
console.log('Open ' + url);
if (!process.argv.includes('--no-browser') && process.platform === 'win32') {
  execFile(join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [url], { windowsHide: true }, () => {});
}
