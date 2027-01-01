// Compare exact source checkouts with a synthetic local transcript only.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, openSync, writeSync, closeSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const beforeRoot = resolve(process.argv[2] ?? '.');
const pairs = Number(process.argv[3] ?? '100');
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 200) throw Error('pairs must be between 1 and 200');
const work = mkdtempSync(join(tmpdir(), 'dashboard-transcript-bench-'));
try {
  const fixture = join(work, 'synthetic.jsonl');
  const fd = openSync(fixture, 'wx');
  try {
    for (let i = 0; i < 5000; ++i) {
      const time = new Date(1704067200000 + i * 3000);
      const reply = new Date(time.getTime() + 1000);
      writeSync(fd, JSON.stringify({ type: 'user', timestamp: time.toISOString(),
        message: { content: 'synthetic prompt ' + i } }) + '\n');
      writeSync(fd, JSON.stringify({ type: 'assistant', timestamp: reply.toISOString(),
        message: { id: 'synthetic-' + i, content: [{ type: 'text', text: 'synthetic '.repeat(410) }],
          usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'end_turn' } }) + '\n');
    }
  } finally {
    closeSync(fd);
  }

  async function bundle(root, name) {
    const outfile = join(work, name + '.mjs');
    const entry = join(root, 'scripts/utils/transcript-parser.ts');
    await build({
      stdin: { contents: `import { parseTranscript } from ${JSON.stringify(entry)};
        const start = performance.now();
        const result = await parseTranscript(process.argv[2]);
        if (!result) throw Error('synthetic parse failed');
        console.log(JSON.stringify({
          elapsedMs: performance.now()-start, rssKiB: process.resourceUsage().maxRSS,
          summary: [result.turnCount, result.turns.length, result.sessionConsumedTokens,
                    result.sessionOutputTokens, result.turns.at(-1)?.prompt]
        }));`, resolveDir: root },
      outfile, bundle: true, format: 'esm', platform: 'node',
      define: { __VERSION__: '"bench"' },
      logLevel: 'silent',
    });
    return outfile;
  }
  console.log(JSON.stringify({ fixtureBytes: statSync(fixture).size, pairs }));
  const bundles = await Promise.all([bundle(beforeRoot, 'before'), bundle(process.cwd(), 'after')]);
  let runId = 0;
  function run(file) {
    const home = join(work, 'home-' + runId++);
    mkdirSync(home);
    const child = spawnSync(process.execPath, [file, fixture], {
      env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8', timeout: 10000,
    });
    rmSync(home, { recursive: true, force: true });
    assert.equal(child.status, 0, child.stderr);
    const report = JSON.parse(child.stdout);
    assert.deepEqual(report.summary, [5000, 50, 600000, 100000, 'synthetic prompt 4999']);
    return report;
  }
  const samples = [[], []];
  for (let i = 0; i < pairs + 4; ++i) {
    const order = i % 2 === 0 ? [1, 0] : [0, 1];
    for (const side of order) {
      const result = run(bundles[side]);
      if (i >= 4) samples[side].push(result);
    }
  }
  function summary(values) {
    values.sort((a,b) => a-b);
    const middle = Math.floor(values.length/2);
    const median = values.length % 2 ? values[middle] : (values[middle-1] + values[middle])/2;
    return [median, ...[.95, .99].map(p => values[Math.ceil(p*values.length)-1])];
  }
  console.log(JSON.stringify(samples.map(series => ({
    timeMs: summary(series.map(x => x.elapsedMs)),
    peakRssMiB: summary(series.map(x => x.rssKiB/1024)),
  })), null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
}
