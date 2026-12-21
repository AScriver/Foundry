import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FactoryEngine } from '../server/engine.mjs';

test('state saves retry only brief Windows rename conflicts and keep the last published snapshot', (t) => {
  const parent = fs.realpathSync(tmpdir());
  const root = fs.mkdtempSync(join(parent, 'foundry-state-'));
  t.after(() => {
    assert.equal(fs.realpathSync(root), root);
    assert.equal(dirname(root), parent);
    fs.rmSync(root, { recursive: true, maxRetries: 3 });
  });
  const engine = new FactoryEngine(root);
  const file = engine.configPath;
  const rename = fs.renameSync;
  let conflict, count, failures, before;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) {
      assert.equal(from, file + '.tmp');
      assert.equal(fs.readFileSync(file, 'utf8'), before);
      if (++count <= failures) throw conflict;
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const win = process.platform === 'win32';
    for (const [code, times] of [['EPERM', 2], ['EBUSY', 1], ['EPERM', 99], ['ENOENT', 1]]) {
      count = 0;
      failures = times;
      conflict = Object.assign(new Error(code), { code });
      before = fs.readFileSync(file, 'utf8');
      const old = engine.config;
      const publish = () => engine.save(old);
      if (win && times <= 2 && code !== 'ENOENT') {
        const next = publish();
        assert.equal(count, times + 1);
        assert.equal(next.revision, old.revision + 1);
        assert.deepEqual(new FactoryEngine(root).config, next);
      } else {
        assert.throws(publish, err => err === conflict);
        assert.equal(count, win && times === 99 ? 5 : 1);
        assert.equal(engine.config, old);
        assert.equal(fs.readFileSync(file, 'utf8'), before);
      }
    }
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});
