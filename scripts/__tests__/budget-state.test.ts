import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dashboard-budget-test-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.resetModules();
});
afterEach(() => vi.unstubAllEnvs());

async function seed(sessions: Record<string, unknown>, dailyTotal = 3) {
  const dir = join(home, '.cache', 'agent-dashboard');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'budget.json'), JSON.stringify({
    date: new Date().toISOString().slice(0, 10), dailyTotal, sessions,
  }));
  return import('../utils/budget.js');
}

it('invalid and overflowing costs leave the known daily total unchanged', async () => {
  const { recordCostAndGetDaily } = await seed({ existing: 3 });
  expect(await recordCostAndGetDaily('existing', Number.NaN)).toBe(3);
  expect(await recordCostAndGetDaily('existing', Infinity)).toBe(3);
  expect(await recordCostAndGetDaily('existing', -2)).toBe(3);
  expect(await recordCostAndGetDaily('existing', 3)).toBe(3);
});

it('restored malformed session cost does not poison later updates', async () => {
  const { recordCostAndGetDaily } = await seed({ bad: 'not-a-number', existing: 3 });
  expect(await recordCostAndGetDaily('bad', 2)).toBe(5);
});

it('prototype names are treated as ordinary independent session IDs', async () => {
  const { recordCostAndGetDaily } = await seed({ existing: 3 });
  expect(await recordCostAndGetDaily('constructor', 1)).toBe(4);
  expect(await recordCostAndGetDaily('__proto__', 2)).toBe(6);
});

it('does not overflow a finite accumulated total', async () => {
  const { recordCostAndGetDaily } = await seed({}, 1e308);
  expect(await recordCostAndGetDaily('new', 1e308)).toBe(1e308);
});
