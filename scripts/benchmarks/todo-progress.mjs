// Compare real local parser summaries on disposable synthetic transcripts.
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

const prior = resolve(process.argv[2] ?? '.');
const pairs = Number(process.argv[3] ?? 100);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 200) throw Error('pairs must be 1–200');
const workspace = mkdtempSync(join(tmpdir(), 'dashboard-todos-bench-'));
const originalHome = process.env.HOME;
const originalProfile = process.env.USERPROFILE;
const originalConfig = process.env.CLAUDE_CONFIG_DIR;
const quant = (values, p) => values.slice().sort((a, b) => a - b)[Math.ceil(p * values.length) - 1].toFixed(4);
try {
  process.env.HOME = workspace;
  process.env.USERPROFILE = workspace;
  assert.equal(resolve(homedir()), resolve(workspace), 'benchmark must not use the real home');
  process.env.CLAUDE_CONFIG_DIR = join(workspace, 'config');
  mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  const modules = [];
  for (const [index, source] of [prior, resolve('.')].entries()) {
    const outfile = join(workspace, 'parser-' + index + '.mjs');
    await build({
      entryPoints: [join(source, 'scripts/utils/transcript-parser.ts')],
      bundle: true, platform: 'node', format: 'esm',
      define: { __VERSION__: '"0.1.8"' }, outfile, logLevel: 'silent',
    });
    modules.push(await import(pathToFileURL(outfile).href));
  }
  for (const [size, repetitions] of [[20, 2000], [10000, 30]]) {
    const todos = Array.from({ length: size }, (_, i) => ({
      content: 'synthetic ' + i, status: i % 5 === 0 ? 'pending' : 'completed',
    }));
    const fixtures = [];
    for (const [index, module] of modules.entries()) {
      const file = join(workspace, size + '-' + index + '.jsonl');
      const entries = [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'TodoWrite', input: { todos } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } },
      ];
      writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      const parsed = await module.parseTranscript(file);
      assert(parsed);
      parsed.tasks = new Map(todos.map((task, n) => [String(n), { subject: task.content, status: task.status }]));
      fixtures.push(parsed);
    }
    for (const method of ['extractTodoProgress', 'extractTaskProgress', 'extractTodoList']) {
      const selected = fixtures.map((data) => method === 'extractTodoList' ? { ...data, tasks: new Map() } : data);
      const expected = modules[0][method](selected[0]);
      assert.deepEqual(modules[1][method](selected[1]), expected);
      const times = [[], []], cpu = [[], []];
      let checksum = 0;
      for (let i = -15; i < pairs; i++) {
        for (const side of [i & 1, 1 - (i & 1)]) {
          const fn = modules[side][method], data = selected[side];
          const cpuStart = process.cpuUsage(), start = performance.now();
          let result;
          for (let n = 0; n < repetitions; n++) {
            result = fn(data);
            checksum += Array.isArray(result) ? result.length : result.completed;
          }
          const elapsed = performance.now() - start, used = process.cpuUsage(cpuStart);
          assert.deepEqual(result, expected);
          if (i >= 0) {
            times[side].push(elapsed);
            cpu[side].push((used.user + used.system) / 1000);
          }
        }
      }
      console.log(size, repetitions, method, 'wall ms',
        times.map((values) => [.5, .95, .99].map((p) => quant(values, p))),
        'cpu ms', cpu.map((values) => [.5, .95, .99].map((p) => quant(values, p))), checksum);
    }
  }
} finally {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalProfile;
  if (originalConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalConfig;
  rmSync(workspace, { recursive: true, force: true });
}
