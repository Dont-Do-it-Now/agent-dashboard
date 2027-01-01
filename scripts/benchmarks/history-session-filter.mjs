// Compare exact source versions using only temporary synthetic history files.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const before = resolve(process.argv[2] ?? '.');
const pairs = Number(process.argv[3] ?? 100);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 200) throw Error('pairs must be between 1 and 200');
const workspace = mkdtempSync(join(tmpdir(), 'dashboard-history-bench-'));
const prior = process.env.CLAUDE_CONFIG_DIR;
const target = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const entry = (id, display) => JSON.stringify({ sessionId: id, display, timestamp: 'time' });
const cases = {
  oldMatch: [entry(target, 'Expected'), ...Array.from({ length: 900 }, (_, i) => entry('other-' + i, 'synthetic prompt '.repeat(12)))],
  escapedMixed: [entry(target, 'Expected'), ...Array.from({ length: 900 }, (_, i) => {
    const line = entry('other-' + i, i % 2 ? 'synthetic\\ncode\\n'.repeat(10) : 'synthetic prompt '.repeat(12));
    return i % 5 === 0 ? line.replace('other-', '\\u006fther-') : line;
  })],
  recentMatch: [...Array.from({ length: 900 }, (_, i) => entry('other-' + i, 'synthetic prompt '.repeat(12))), entry(target, 'Expected')],
};
try {
  const modules = await Promise.all([before, process.cwd()].map(async (root, i) => {
    const out = join(workspace, 'version-' + i + '.mjs');
    await build({ entryPoints: [join(root, 'scripts/utils/history-parser.ts')], outfile: out,
      bundle: true, format: 'esm', platform: 'node', logLevel: 'silent' });
    return import(pathToFileURL(out));
  }));
  for (const [name, lines] of Object.entries(cases)) {
    const fixture = lines.join('\n');
    assert(Buffer.byteLength(fixture) < 256 * 1024);
    const dirs = [0, 1].map(i => {
      const dir = join(workspace, name + '-' + i);
      mkdirSync(dir);
      writeFileSync(join(dir, 'history.jsonl'), fixture);
      return dir;
    });
    const results = [[], []];
    for (let i = 0; i < pairs + 4; ++i) {
      // Alternate config paths so both versions actually parse the fixture,
      // not their cached result. Alternate ordering to reduce timing bias.
      process.env.CLAUDE_CONFIG_DIR = dirs[i % 2];
      for (const side of i % 2 ? [0, 1] : [1, 0]) {
        const start = performance.now();
        const value = await modules[side].getLastUserPrompt(target);
        const elapsed = performance.now() - start;
        assert.deepEqual(value, { text: 'Expected', timestamp: 'time' });
        if (i >= 4) results[side].push(elapsed);
      }
    }
    const summary = values => {
      values.sort((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      return [values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2,
        ...[.95, .99].map(p => values[Math.ceil(p * values.length) - 1])];
    };
    console.log(JSON.stringify({ name, fixtureBytes: Buffer.byteLength(fixture), pairs,
      beforeMsP50P95P99: summary(results[0]), afterMsP50P95P99: summary(results[1]) }));
  }
} finally {
  if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = prior;
  rmSync(workspace, { recursive: true, force: true });
}
