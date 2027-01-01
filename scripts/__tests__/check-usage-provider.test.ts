import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let directory: string;
let bundle: string;
let preload: string;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'dashboard-provider-test-'));
  bundle = join(directory, 'check-usage.mjs');
  preload = join(directory, 'offline.mjs');
  await build({
    entryPoints: ['scripts/check-usage.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    define: { __VERSION__: JSON.stringify('test') },
  });
  // Use only synthetic responses and block actual subprocesses, including
  // macOS keychain access, while recording which provider was probed.
  writeFileSync(preload, `
import { appendFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
const trace = (event) => appendFileSync(process.env.TEST_TRACE, event + '\\n');
for (const name of ['stat', 'readFile']) {
  const real = fsp[name];
  fsp[name] = function (file, ...args) {
    const path = String(file).replaceAll('\\\\', '/');
    if (path.includes('/.claude/')) trace('probe:claude');
    if (path.includes('/.codex/')) trace('probe:codex');
    if (path.includes('/.gemini/antigravity-cli/')) trace('probe:antigravity');
    else if (path.includes('/.gemini/')) trace('probe:gemini');
    return real.call(this, file, ...args);
  }
}
cp.execFile = (command, args, opts, cb) => {
  const emitter = new EventEmitter();
  if (command === 'security' && args.includes('Claude Code-credentials')) {
    trace('probe:claude');
    queueMicrotask(() => cb(null, JSON.stringify({claudeAiOauth: {accessToken: 'fake-claude'}})));
  } else {
    trace(command === 'security' ? 'probe:gemini' : 'subprocess:' + command);
    queueMicrotask(() => cb(new Error('No subprocess in fixture'), '', ''));
  }
  return emitter;
};
syncBuiltinESMExports();
globalThis.fetch = async (url) => {
  const host = new URL(url).hostname;
  trace('fetch:' + host);
  if (host === 'api.anthropic.com') {
    return new Response(JSON.stringify({five_hour: {utilization: 12, resets_at: '2030-01-01T00:00:00Z'}}));
  }
  if (host === 'chatgpt.com') {
    return new Response(JSON.stringify({plan_type: 'plus', rate_limit: {
      primary_window: {used_percent: 27, limit_window_seconds: 18000, reset_at: 1893456000},
      secondary_window: null,
    }}));
  }
  if (host === 'api.z.ai') {
    return new Response(JSON.stringify({data: {limits: [{type:'TOKENS_LIMIT', percentage: 45}]}}));
  }
  throw new Error('Unexpected provider call in test fixture');
};
`);
});

afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function run(args: string[], installed = true, zai = false) {
  const home = mkdtempSync(join(directory, 'home-'));
  const traceFile = join(home, 'trace.txt');
  writeFileSync(traceFile, '');
  if (installed) {
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(home, '.codex'));
    writeFileSync(join(home, '.claude', '.credentials.json'), JSON.stringify({claudeAiOauth: {accessToken:'fake-claude'}}));
    writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify({tokens: {access_token:'fake-codex', account_id:'fake-account'}}));
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "fixture-model"\n');
  }
  const result = spawnSync(process.execPath, ['--import', preload, bundle, ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      LANG: 'en_US.UTF-8',
      TEST_TRACE: traceFile,
      ...(zai ? {ANTHROPIC_BASE_URL:'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN:'fake-zai'} : {}),
    },
  });
  if (result.error) throw result.error;
  const trace = [...new Set(readFileSync(traceFile, 'utf8').trim().split('\n').filter(Boolean))].sort();
  return { ...result, trace };
}

describe('check-usage provider selector (CLI entry point)', () => {
  it('queries and displays only Codex, leaving other JSON fields null', () => {
    const out = run(['--provider', 'codex', '--json'], true, true);
    expect(out.status).toBe(0);
    expect(out.trace).toEqual(['fetch:chatgpt.com', 'probe:codex']);
    expect(JSON.parse(out.stdout)).toMatchObject({
      claude: null, codex: { available: true, error: false, fiveHourPercent: 27 },
      gemini: null, antigravity: null, zai: null, recommendation: null,
      recommendationReason: expect.stringContaining('all providers'),
    });
  });

  it('preserves the focused text report and localized reason', () => {
    const out = run(['--provider=CLAUDE', '--lang', 'ko']);
    expect(out.status).toBe(0);
    expect(out.trace).toEqual(['fetch:api.anthropic.com', 'probe:claude']);
    expect(out.stdout).toContain('[Claude]');
    expect(out.stdout).toContain('12%');
    expect(out.stdout).not.toContain('[Codex]');
    expect(out.stdout).toContain('전체 공급자');
  });

  it('accepts z.ai alias without probing unrelated credentials', () => {
    const out = run(['--provider', 'z.ai', '--json'], true, true);
    expect(out.status).toBe(0);
    expect(out.trace).toEqual(['fetch:api.z.ai']);
    expect(JSON.parse(out.stdout)).toMatchObject({
      claude: null, codex: null, gemini: null, antigravity: null,
      zai: { available: true, error: false, fiveHourPercent: 45 }, recommendation: null,
    });
  });

  it.each(['codex', 'gemini', 'antigravity', 'zai'])('reports unavailable %s explicitly', (provider) => {
    const out = run(['--provider', provider, '--json'], false);
    expect(out.status).toBe(0);
    expect(out.trace).toEqual(provider === 'zai' ? [] : [`probe:${provider}`]);
    const data = JSON.parse(out.stdout);
    expect(data[provider]).toMatchObject({available: false, error: false, primaryPercent: null});
    expect(data.recommendation).toBeNull();
  });

  it.each([['--provider'], ['--provider=', '--json'], ['--provider', 'unknown'],
    ['--provider', 'codex', '--provider=claude'], ['--provider', '--json']])(
    'rejects malformed provider options before provider access: %j', (...args) => {
      const out = run([...args, '--json'], true, true);
      expect(out.status).toBe(1);
      expect(out.trace).toEqual([]);
      expect(JSON.parse(out.stdout)).toMatchObject({error: expect.stringContaining('--provider')});
    });

  it('preserves default multi-provider JSON and recommendation', () => {
    const out = run(['--json']);
    expect(out.status).toBe(0);
    expect(out.trace).toEqual(['fetch:api.anthropic.com', 'fetch:chatgpt.com', 'probe:antigravity', 'probe:claude', 'probe:codex', 'probe:gemini']);
    expect(JSON.parse(out.stdout)).toMatchObject({
      claude: {fiveHourPercent: 12}, codex: {fiveHourPercent: 27}, gemini: null,
      antigravity: null, zai: null, recommendation: 'claude',
    });
  });
});
